package http

import (
	"context"
	"encoding/json"
	"errors"
	stdhttp "net/http"
	"strings"
	"time"

	"github.com/zoiko/zoikopay/internal/apigen/governanceapi"
	"github.com/zoiko/zoikopay/internal/notify/app"
	"github.com/zoiko/zoikopay/internal/notify/domain"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/audit"
	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/httpauth"
	"github.com/zoiko/zoikopay/internal/platform/idempotency"
)

const (
	read   = authz.WebhookConfigRead
	manage = authz.WebhookConfigUpdate

	resEndpoint = "webhook_endpoint"
	resSecret   = "webhook_signing_secret"
	resDelivery = "webhook_delivery"
	resEvent    = "event"

	// timeKey formats times in request fingerprints.
	timeKey = time.RFC3339Nano
)

// ListWebhookEventTypes serves GET /v1/event_types: the catalog, to anyone
// holding a live grant (deny by default for a caller with none).
func (h *Handler) ListWebhookEventTypes(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	audit.Describe(r.Context(), "listWebhookEventTypes", "", "", "")
	p, ok := httpauth.PrincipalFrom(r.Context())
	if !ok || !p.HasAccess() {
		httpauth.WriteProblem(w, r, apierror.New(apierror.PermissionDenied, "You need a role in a merchant account to see this."))
		return
	}
	out := governanceapi.WebhookEventTypeList{Object: "list", Data: make([]governanceapi.WebhookEventType, 0, len(domain.Catalog))}
	for _, e := range domain.Catalog {
		t := governanceapi.WebhookEventType{
			Object: "webhook_event_type", Name: e.Name, Group: e.Group, ObjectType: e.Object, Meaning: e.Meaning,
			NotMeaning: e.NotMeaning, Available: e.Available, SchemaVersion: domain.SchemaVersion,
		}
		if !e.Available {
			reason := e.Reason
			t.UnavailableReason = &reason
		}
		out.Data = append(out.Data, t)
	}
	writeJSON(w, stdhttp.StatusOK, "", out)
}

// ValidateWebhookEndpointUrl applies the registration checks without
// storing anything; the key is required by the contract but nothing is
// recorded, since nothing changes.
func (h *Handler) ValidateWebhookEndpointUrl(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	params governanceapi.ValidateWebhookEndpointUrlParams) {
	c, ok := h.access(w, r, manage, merchantID, "validateWebhookEndpointUrl", "", "")
	if !ok {
		return
	}
	if _, err := idempotency.ParseHeader([]string{params.IdempotencyKey}); err != nil {
		httpauth.WriteProblem(w, r, apierror.New(apierror.IdempotencyKeyRequired, "Send Idempotency-Key as a quoted UUID."))
		return
	}
	var body governanceapi.WebhookUrlCheckRequest
	if !readJSON(w, r, &body) {
		return
	}
	out := governanceapi.WebhookUrlCheck{Object: "webhook_url_check", Allowed: true}
	host, err := h.svc.CheckURL(r.Context(), c.scope.Environment, body.Url)
	switch {
	case err == nil:
		out.Host = &host
	case errors.Is(err, app.ErrUnsafeURL):
		reason := refusedReason(err)
		out.Allowed, out.Reason = false, &reason
	default:
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, "", out)
}

// CreateWebhookEndpoint registers an endpoint. Its signing secret is in the
// first response only; a replay returns the endpoint without it.
func (h *Handler) CreateWebhookEndpoint(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	params governanceapi.CreateWebhookEndpointParams) {
	c, ok := h.access(w, r, manage, merchantID, "createWebhookEndpoint", resEndpoint, "")
	if !ok {
		return
	}
	var body governanceapi.WebhookEndpointCreate
	if !readJSON(w, r, &body) {
		return
	}
	in := app.NewEndpoint{Scope: c.scope, MerchantID: c.merchant, URL: body.Url}
	fp := map[string]any{"url": body.Url}
	if body.Description != nil {
		in.Description, fp["description"] = *body.Description, *body.Description
	}
	if body.EnabledEvents != nil {
		if len(*body.EnabledEvents) > maxEvents {
			httpauth.WriteProblem(w, r, apierror.Validation("At most 50 event types."))
			return
		}
		in.Events, fp["enabled_events"] = *body.EnabledEvents, strs(*body.EnabledEvents)
	}
	ctx, ok := c.command(w, r, params.IdempotencyKey, routePrefix+"/webhook_endpoints", "webhook_endpoint.create", nil, fp,
		stdhttp.StatusCreated)
	if !ok {
		return
	}
	created, err := h.svc.CreateEndpoint(ctx, in)
	id := created.EndpointID
	rp, replay := replayed(err)
	if replay {
		id = rp.ResourceID
	} else if err != nil {
		h.fail(w, r, c, err)
		return
	}
	audit.Describe(r.Context(), c.action, resEndpoint, id, c.scope.TenantID)
	v, err := h.svc.GetEndpoint(r.Context(), c.ref(id))
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	out := governanceapi.WebhookEndpointCreated{Object: "webhook_endpoint_created", Endpoint: wireEndpoint(v)}
	status := stdhttp.StatusCreated
	if replay {
		status = rp.Status
	} else {
		secret := created.Secret
		out.SigningSecret = &governanceapi.WebhookSigningSecretIssued{
			Object: "webhook_signing_secret", Id: created.KeyID, EndpointId: id, State: "active", Secret: &secret,
		}
	}
	writeJSON(w, status, "", out)
}

// ListWebhookEndpoints serves the merchant's endpoints.
func (h *Handler) ListWebhookEndpoints(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId) {
	c, ok := h.access(w, r, read, merchantID, "listWebhookEndpoints", "", "")
	if !ok {
		return
	}
	list, err := h.svc.ListEndpoints(r.Context(), c.scope, c.merchant)
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	out := governanceapi.WebhookEndpointList{Object: "list", Data: make([]governanceapi.WebhookEndpoint, 0, len(list))}
	for _, v := range list {
		out.Data = append(out.Data, wireEndpoint(v))
	}
	writeJSON(w, stdhttp.StatusOK, "", out)
}

// GetWebhookEndpoint serves one endpoint with its ETag.
func (h *Handler) GetWebhookEndpoint(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId) {
	c, ok := h.access(w, r, read, merchantID, "getWebhookEndpoint", resEndpoint, endpointID)
	if !ok {
		return
	}
	v, err := h.svc.GetEndpoint(r.Context(), c.ref(endpointID))
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, endpointETag(v.RowVersion), wireEndpoint(v))
}

// UpdateWebhookEndpoint edits an endpoint under If-Match.
func (h *Handler) UpdateWebhookEndpoint(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, params governanceapi.UpdateWebhookEndpointParams) {
	c, ok := h.access(w, r, manage, merchantID, "updateWebhookEndpoint", resEndpoint, endpointID)
	if !ok {
		return
	}
	version, ok := parseIfMatch(params.IfMatch)
	if !ok {
		httpauth.WriteProblem(w, r, apierror.New(apierror.VersionConflict, "If-Match does not name a version of this endpoint."))
		return
	}
	var body governanceapi.WebhookEndpointUpdate
	if !readJSON(w, r, &body) {
		return
	}
	if body.Url == nil && body.Description == nil && body.EnabledEvents == nil {
		httpauth.WriteProblem(w, r, apierror.Validation("Send at least one of url, description and enabled_events."))
		return
	}
	if body.EnabledEvents != nil && len(*body.EnabledEvents) > maxEvents {
		httpauth.WriteProblem(w, r, apierror.Validation("At most 50 event types."))
		return
	}
	v, err := h.svc.UpdateEndpoint(r.Context(), c.ref(endpointID), app.EndpointChange{
		URL: body.Url, Description: body.Description, Events: body.EnabledEvents, ExpectedVersion: version,
	})
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, endpointETag(v.RowVersion), wireEndpoint(v))
}

// DeleteWebhookEndpoint revokes an endpoint; its history is kept.
func (h *Handler) DeleteWebhookEndpoint(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, params governanceapi.DeleteWebhookEndpointParams) {
	c, ok := h.access(w, r, manage, merchantID, "deleteWebhookEndpoint", resEndpoint, endpointID)
	if !ok {
		return
	}
	v, err := h.svc.DeleteEndpoint(r.Context(), c.ref(endpointID), params.ConfirmHost)
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, "", wireEndpoint(v))
}

// DisableWebhookEndpoint pauses an endpoint.
func (h *Handler) DisableWebhookEndpoint(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, params governanceapi.DisableWebhookEndpointParams) {
	h.transition(w, r, merchantID, endpointID, params.IdempotencyKey, "disableWebhookEndpoint", "disable", h.svc.DisableEndpoint)
}

// EnableWebhookEndpoint resumes an endpoint.
func (h *Handler) EnableWebhookEndpoint(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, params governanceapi.EnableWebhookEndpointParams) {
	h.transition(w, r, merchantID, endpointID, params.IdempotencyKey, "enableWebhookEndpoint", "enable", h.svc.EnableEndpoint)
}

func (h *Handler) transition(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID, endpointID, key, action, verb string,
	apply func(context.Context, app.EndpointRef) (app.EndpointView, error)) {
	c, ok := h.access(w, r, manage, merchantID, action, resEndpoint, endpointID)
	if !ok {
		return
	}
	ctx, ok := c.command(w, r, key, routePrefix+"/webhook_endpoints/{endpoint_id}/"+verb, "webhook_endpoint."+verb,
		map[string]string{"endpoint_id": endpointID}, nil, stdhttp.StatusOK)
	if !ok {
		return
	}
	v, err := apply(ctx, c.ref(endpointID))
	if _, replay := replayed(err); replay {
		v, err = h.svc.GetEndpoint(r.Context(), c.ref(endpointID))
	}
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, "", wireEndpoint(v))
}

// SendWebhookTestEvent queues a signed test event.
func (h *Handler) SendWebhookTestEvent(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, params governanceapi.SendWebhookTestEventParams) {
	c, ok := h.access(w, r, manage, merchantID, "sendWebhookTestEvent", resEndpoint, endpointID)
	if !ok {
		return
	}
	ctx, ok := c.command(w, r, params.IdempotencyKey, routePrefix+"/webhook_endpoints/{endpoint_id}/test_events",
		"webhook_endpoint.test", map[string]string{"endpoint_id": endpointID}, nil, stdhttp.StatusAccepted)
	if !ok {
		return
	}
	te, err := h.svc.SendTestEvent(ctx, c.scope, c.merchant, endpointID)
	h.testEvent(w, r, c, te, err)
}

// testEvent answers a queued test, or replays one from its delivery.
func (h *Handler) testEvent(w stdhttp.ResponseWriter, r *stdhttp.Request, c call, te app.TestEvent, err error) {
	status := stdhttp.StatusAccepted
	if rp, replay := replayed(err); replay {
		var d app.DeliveryView
		d, err = h.svc.GetDelivery(r.Context(), c.scope, c.merchant, rp.ResourceID)
		te, status = app.TestEvent{EventID: d.EventID, DeliveryID: d.DeliveryID}, rp.Status
	}
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, status, "", governanceapi.WebhookTestEvent{Object: "webhook_test_event", EventId: te.EventID, DeliveryId: te.DeliveryID})
}

// ListWebhookSigningSecrets lists key IDs and states, never values.
func (h *Handler) ListWebhookSigningSecrets(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId) {
	c, ok := h.access(w, r, read, merchantID, "listWebhookSigningSecrets", resEndpoint, endpointID)
	if !ok {
		return
	}
	keys, err := h.svc.ListKeys(r.Context(), c.ref(endpointID))
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	out := governanceapi.WebhookSigningSecretList{Object: "list", Data: make([]governanceapi.WebhookSigningSecret, 0, len(keys))}
	for _, k := range keys {
		out.Data = append(out.Data, wireKey(k))
	}
	writeJSON(w, stdhttp.StatusOK, "", out)
}

// RollWebhookSigningSecret starts a planned roll or makes an emergency one.
// The new secret is in the first response only.
func (h *Handler) RollWebhookSigningSecret(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, params governanceapi.RollWebhookSigningSecretParams) {
	c, ok := h.access(w, r, manage, merchantID, "rollWebhookSigningSecret", resEndpoint, endpointID)
	if !ok {
		return
	}
	var body governanceapi.WebhookSecretRoll
	if !readJSON(w, r, &body) {
		return
	}
	fp := map[string]any{"mode": string(body.Mode)}
	switch body.Mode {
	case "planned":
		if body.Reason != nil {
			httpauth.WriteProblem(w, r, apierror.Validation("A reason is for an emergency roll only."))
			return
		}
	case "emergency":
		if body.Reason == nil {
			httpauth.WriteProblem(w, r, apierror.Validation("An emergency roll needs a reason.",
				apierror.FieldError{Field: "reason", Reason: "required"}))
			return
		}
		fp["reason"] = *body.Reason
		// The audit log has no free text (Q38); the action names the kind.
		c.action = "emergencyRollWebhookSigningSecret"
		audit.Describe(r.Context(), c.action, resEndpoint, endpointID, c.scope.TenantID)
	default:
		httpauth.WriteProblem(w, r, apierror.Validation("mode must be planned or emergency.", apierror.FieldError{Field: "mode", Reason: "invalid"}))
		return
	}
	ctx, ok := c.command(w, r, params.IdempotencyKey, routePrefix+"/webhook_endpoints/{endpoint_id}/signing_secrets",
		"webhook_signing_secret.roll", map[string]string{"endpoint_id": endpointID}, fp, stdhttp.StatusCreated)
	if !ok {
		return
	}
	var ns app.NewSecret
	var err error
	if body.Mode == "emergency" {
		ns, err = h.svc.EmergencyRoll(ctx, c.ref(endpointID), *body.Reason)
	} else {
		ns, err = h.svc.StartRoll(ctx, c.ref(endpointID))
	}
	if rp, replay := replayed(err); replay {
		k, err := h.key(r, c, endpointID, rp.ResourceID)
		if err != nil {
			h.fail(w, r, c, err)
			return
		}
		writeJSON(w, rp.Status, "", governanceapi.WebhookSigningSecretIssued{
			Object: "webhook_signing_secret", Id: k.KeyID, EndpointId: endpointID,
			State: governanceapi.WebhookSigningSecretIssuedState(strings.ToLower(k.State)),
		})
		return
	}
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	secret := ns.Secret
	writeJSON(w, stdhttp.StatusCreated, "", governanceapi.WebhookSigningSecretIssued{
		Object: "webhook_signing_secret", Id: ns.KeyID, EndpointId: endpointID,
		State: governanceapi.WebhookSigningSecretIssuedState(strings.ToLower(ns.State)), Secret: &secret,
	})
}

// key returns one of the endpoint's signing keys, or ErrKeyNotFound.
func (h *Handler) key(r *stdhttp.Request, c call, endpointID, keyID string) (app.KeyView, error) {
	keys, err := h.svc.ListKeys(r.Context(), c.ref(endpointID))
	if err != nil {
		return app.KeyView{}, err
	}
	for _, k := range keys {
		if k.KeyID == keyID {
			return k, nil
		}
	}
	return app.KeyView{}, app.ErrKeyNotFound
}

// SendWebhookRollTestEvent queues a test signed with the next secret.
func (h *Handler) SendWebhookRollTestEvent(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, keyID governanceapi.WebhookSigningSecretId,
	params governanceapi.SendWebhookRollTestEventParams) {
	c, ok := h.access(w, r, manage, merchantID, "sendWebhookRollTestEvent", resSecret, keyID)
	if !ok {
		return
	}
	ctx, ok := c.command(w, r, params.IdempotencyKey,
		routePrefix+"/webhook_endpoints/{endpoint_id}/signing_secrets/{signing_secret_id}/test_events", "webhook_signing_secret.test",
		map[string]string{"endpoint_id": endpointID, "signing_secret_id": keyID}, nil, stdhttp.StatusAccepted)
	if !ok {
		return
	}
	te, err := h.svc.SendRollTestFor(ctx, c.ref(endpointID), keyID)
	h.testEvent(w, r, c, te, err)
}

// ActivateWebhookSigningSecret switches to a confirmed next secret.
func (h *Handler) ActivateWebhookSigningSecret(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, keyID governanceapi.WebhookSigningSecretId,
	params governanceapi.ActivateWebhookSigningSecretParams) {
	h.keyChange(w, r, merchantID, endpointID, keyID, params.IdempotencyKey, "activateWebhookSigningSecret", "activate", h.svc.ActivateKey)
}

// RevokeWebhookSigningSecret cancels a next secret.
func (h *Handler) RevokeWebhookSigningSecret(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, keyID governanceapi.WebhookSigningSecretId,
	params governanceapi.RevokeWebhookSigningSecretParams) {
	h.keyChange(w, r, merchantID, endpointID, keyID, params.IdempotencyKey, "revokeWebhookSigningSecret", "revoke", h.svc.RevokeKey)
}

func (h *Handler) keyChange(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID, endpointID, keyID, key, action, verb string,
	apply func(context.Context, app.EndpointRef, string) (app.KeyView, error)) {
	c, ok := h.access(w, r, manage, merchantID, action, resSecret, keyID)
	if !ok {
		return
	}
	ctx, ok := c.command(w, r, key, routePrefix+"/webhook_endpoints/{endpoint_id}/signing_secrets/{signing_secret_id}/"+verb,
		"webhook_signing_secret."+verb, map[string]string{"endpoint_id": endpointID, "signing_secret_id": keyID}, nil, stdhttp.StatusOK)
	if !ok {
		return
	}
	k, err := apply(ctx, c.ref(endpointID), keyID)
	if rp, replay := replayed(err); replay {
		k, err = h.key(r, c, endpointID, rp.ResourceID)
	}
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, "", wireKey(k))
}

// ListWebhookDeliveries serves one page of an endpoint's deliveries.
func (h *Handler) ListWebhookDeliveries(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	endpointID governanceapi.WebhookEndpointId, params governanceapi.ListWebhookDeliveriesParams) {
	c, ok := h.access(w, r, read, merchantID, "listWebhookDeliveries", resEndpoint, endpointID)
	if !ok {
		return
	}
	list, more, err := h.svc.ListDeliveries(r.Context(), c.ref(endpointID), page(params.Limit, params.StartingAfter))
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	out := governanceapi.WebhookDeliveryList{Object: "list", HasMore: more, Data: make([]governanceapi.WebhookDelivery, 0, len(list))}
	for _, d := range list {
		out.Data = append(out.Data, wireDelivery(d))
	}
	writeJSON(w, stdhttp.StatusOK, "", out)
}

// GetWebhookDelivery serves one delivery with its attempts.
func (h *Handler) GetWebhookDelivery(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	deliveryID governanceapi.WebhookDeliveryId) {
	c, ok := h.access(w, r, read, merchantID, "getWebhookDelivery", resDelivery, deliveryID)
	if !ok {
		return
	}
	d, err := h.svc.GetDelivery(r.Context(), c.scope, c.merchant, deliveryID)
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, "", wireDelivery(d))
}

// ResendWebhookDelivery sends one finished delivery's event again.
func (h *Handler) ResendWebhookDelivery(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	deliveryID governanceapi.WebhookDeliveryId, params governanceapi.ResendWebhookDeliveryParams) {
	c, ok := h.access(w, r, manage, merchantID, "resendWebhookDelivery", resDelivery, deliveryID)
	if !ok {
		return
	}
	ctx, ok := c.command(w, r, params.IdempotencyKey, routePrefix+"/webhook_deliveries/{delivery_id}/resend", "webhook_delivery.resend",
		map[string]string{"delivery_id": deliveryID}, nil, stdhttp.StatusAccepted)
	if !ok {
		return
	}
	res, err := h.svc.ResendDelivery(ctx, c.scope, c.merchant, deliveryID)
	status := stdhttp.StatusAccepted
	if rp, replay := replayed(err); replay {
		res, status, err = app.Resent{DeliveryID: rp.ResourceID, ResendOf: deliveryID}, rp.Status, nil
	}
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, status, "", governanceapi.WebhookResend{Object: "webhook_resend", DeliveryId: res.DeliveryID, ResendOf: res.ResendOf})
}

// ResendWebhookDeliveries resends an endpoint's events in a time range.
func (h *Handler) ResendWebhookDeliveries(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	params governanceapi.ResendWebhookDeliveriesParams) {
	c, ok := h.access(w, r, manage, merchantID, "resendWebhookDeliveries", "", "")
	if !ok {
		return
	}
	var body governanceapi.WebhookBulkResendRequest
	if !readJSON(w, r, &body) {
		return
	}
	audit.Describe(r.Context(), c.action, resEndpoint, body.EndpointId, c.scope.TenantID)
	c.resType, c.resID = resEndpoint, body.EndpointId
	ctx, ok := c.command(w, r, params.IdempotencyKey, routePrefix+"/webhook_deliveries/resend", "webhook_delivery.resend_range", nil,
		map[string]any{"endpoint_id": body.EndpointId, "from": body.From.UTC().Format(timeKey), "to": body.To.UTC().Format(timeKey)},
		stdhttp.StatusAccepted)
	if !ok {
		return
	}
	res, err := h.svc.ResendRange(ctx, c.ref(body.EndpointId), body.From, body.To)
	status := stdhttp.StatusAccepted
	if rp, replay := replayed(err); replay {
		res, err = app.ParseBulkResent(rp.ResourceID)
		status = rp.Status
	}
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	out := governanceapi.WebhookBulkResend{Object: "webhook_bulk_resend", Skipped: res.Skipped, Queued: make([]governanceapi.WebhookResend, 0, len(res.Queued))}
	for _, q := range res.Queued {
		out.Queued = append(out.Queued, governanceapi.WebhookResend{Object: "webhook_resend", DeliveryId: q.DeliveryID, ResendOf: q.ResendOf})
	}
	writeJSON(w, status, "", out)
}

// ListWebhookEvents serves one page of the merchant's public events.
func (h *Handler) ListWebhookEvents(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	params governanceapi.ListWebhookEventsParams) {
	c, ok := h.access(w, r, read, merchantID, "listWebhookEvents", "", "")
	if !ok {
		return
	}
	list, more, err := h.svc.ListEvents(r.Context(), c.scope, c.merchant, page(params.Limit, params.StartingAfter))
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	out := governanceapi.WebhookEventList{Object: "list", HasMore: more, Data: make([]governanceapi.WebhookEvent, 0, len(list))}
	for _, e := range list {
		we, err := wireEvent(e)
		if err != nil {
			h.fail(w, r, c, err)
			return
		}
		out.Data = append(out.Data, we)
	}
	writeJSON(w, stdhttp.StatusOK, "", out)
}

// GetWebhookEvent serves one public event with its exact body.
func (h *Handler) GetWebhookEvent(w stdhttp.ResponseWriter, r *stdhttp.Request, merchantID governanceapi.MerchantId,
	eventID governanceapi.WebhookEventId) {
	c, ok := h.access(w, r, read, merchantID, "getWebhookEvent", resEvent, eventID)
	if !ok {
		return
	}
	e, err := h.svc.GetEvent(r.Context(), c.scope, c.merchant, eventID)
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	we, err := wireEvent(e)
	if err != nil {
		h.fail(w, r, c, err)
		return
	}
	writeJSON(w, stdhttp.StatusOK, "", we)
}

// --- wire mapping (lower case on the wire, Q29) ---------------------------------

func lower[T ~string](s string) T { return T(strings.ToLower(s)) }

func wireEndpoint(v app.EndpointView) governanceapi.WebhookEndpoint {
	out := governanceapi.WebhookEndpoint{
		Object: "webhook_endpoint", Id: v.EndpointID, MerchantId: v.MerchantID,
		Environment: lower[governanceapi.WebhookEndpointEnvironment](v.Environment),
		Status:      lower[governanceapi.WebhookEndpointStatus](v.Status), Verified: v.Verified, UrlHost: v.Host,
		EnabledEvents: append([]string{}, v.Events...), ApiVersion: v.APIVersion, Version: v.RowVersion,
		CreatedAt: v.CreatedAt, UpdatedAt: v.UpdatedAt, VerifiedAt: v.VerifiedAt, DeletedAt: v.RevokedAt,
	}
	if v.Description != "" {
		d := v.Description
		out.Description = &d
	}
	if v.LocalTest {
		t := true
		out.LocalTest = &t
	}
	return out
}

func wireKey(k app.KeyView) governanceapi.WebhookSigningSecret {
	return governanceapi.WebhookSigningSecret{
		Object: "webhook_signing_secret", Id: k.KeyID, State: lower[governanceapi.WebhookSigningSecretState](k.State),
		CreatedAt: k.CreatedAt, ActivatedAt: k.ActivatedAt, RetiredAt: k.RetiredAt, RevokedAt: k.RevokedAt, ExpiresAt: k.ExpiresAt,
	}
}

func wireDelivery(d app.DeliveryView) governanceapi.WebhookDelivery {
	out := governanceapi.WebhookDelivery{
		Object: "webhook_delivery", Id: d.DeliveryID, EndpointId: d.EndpointID, EventId: d.EventID,
		Kind: lower[governanceapi.WebhookDeliveryKind](d.Kind), ResendOf: d.ResendOf,
		Status: lower[governanceapi.WebhookDeliveryStatus](d.Status), AttemptCount: d.Attempts,
		NextAttemptAt: d.NextDue, ExpiresAt: d.ExpiresAt, CreatedAt: d.CreatedAt, CompletedAt: d.CompletedAt,
	}
	if d.EventType != "" {
		t := d.EventType
		out.EventType = &t
	}
	if d.LastOutcome != nil {
		o := lower[governanceapi.WebhookAttemptOutcome](*d.LastOutcome)
		out.LastOutcome = &o
	}
	if d.AttemptList != nil {
		list := make([]governanceapi.WebhookAttempt, 0, len(d.AttemptList))
		for _, a := range d.AttemptList {
			wa := governanceapi.WebhookAttempt{
				Object: "webhook_attempt", Id: a.AttemptID, AttemptNumber: a.Number, SigningSecretId: a.KeyID,
				SignedAt: a.SignedAt, StartedAt: a.StartedAt, FinishedAt: a.FinishedAt,
				Outcome: lower[governanceapi.WebhookAttemptOutcome](a.Outcome), HttpStatus: a.HTTPStatus, ConnectedIp: a.ConnectedIP,
			}
			// Only the public transport errors are shown: an abandoned attempt
			// (its worker stopped, 45.G3) is a plain no_answer.
			if a.TransportError != nil {
				if te := lower[governanceapi.WebhookAttemptTransportError](*a.TransportError); te.Valid() {
					wa.TransportError = &te
				}
			}
			list = append(list, wa)
		}
		out.Attempts = &list
	}
	return out
}

func wireEvent(e app.EventView) (governanceapi.WebhookEvent, error) {
	var body map[string]any
	if err := json.Unmarshal(e.Body, &body); err != nil {
		return governanceapi.WebhookEvent{}, err
	}
	return governanceapi.WebhookEvent{
		Object: "event", Id: e.EventID, Type: e.Type, SchemaVersion: e.SchemaVersion, ApiVersion: e.APIVersion,
		Environment: lower[governanceapi.WebhookEventEnvironment](e.Environment), Simulated: e.Simulated,
		OccurredAt: e.OccurredAt, CreatedAt: e.CreatedAt, Body: body, DeliveryCount: e.Deliveries,
	}, nil
}
