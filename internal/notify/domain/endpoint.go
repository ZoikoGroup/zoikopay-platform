package domain

import (
	"errors"
	"fmt"
)

// EndpointStatus is a merchant webhook endpoint's lifecycle state (04-07 §8; OPEN_QUESTIONS Q45 45.6).
//
// 04-07's ROTATING_KEY is modeled as a key state (KeyNext), not an endpoint
// state, and DRAFT is not used: an endpoint is saved only with a checked URL.
type EndpointStatus string

// Endpoint states.
const (
	// EndpointPendingVerification: saved, but no signed test delivery has been acknowledged yet (45.5).
	// Only test events are sent.
	EndpointPendingVerification EndpointStatus = "PENDING_VERIFICATION"
	// EndpointActive: verified; receives the events it subscribes to.
	EndpointActive EndpointStatus = "ACTIVE"
	// EndpointDisabled: paused by the merchant. Nothing is sent.
	EndpointDisabled EndpointStatus = "DISABLED"
	// EndpointSuspended: stopped by Zoiko Pay (auto-suspend, 45.L3). Only test events are sent, to resume.
	EndpointSuspended EndpointStatus = "SUSPENDED"
	// EndpointRevoked: deleted. Terminal: secrets unusable, nothing is sent, history is kept.
	EndpointRevoked EndpointStatus = "REVOKED"
)

// EndpointEvent is something that happens to an endpoint.
type EndpointEvent string

// Endpoint events.
const (
	// Verified: a signed test delivery to the endpoint was acknowledged with a 2xx.
	Verified EndpointEvent = "VERIFIED"
	// Disable: the merchant pauses the endpoint.
	Disable EndpointEvent = "DISABLE"
	// Enable: the merchant resumes a paused endpoint.
	Enable EndpointEvent = "ENABLE"
	// Suspend: Zoiko Pay stops a failing endpoint. Resuming needs a new verification.
	Suspend EndpointEvent = "SUSPEND"
	// URLChanged: the destination changed. The new URL must be verified again.
	URLChanged EndpointEvent = "URL_CHANGED"
	// Revoke: the merchant deletes the endpoint.
	Revoke EndpointEvent = "REVOKE"
)

// ErrTransition is returned for an event the endpoint's state does not allow.
var ErrTransition = errors.New("transition not allowed")

// Endpoint is the part of an endpoint that its lifecycle rules need.
type Endpoint struct {
	Status EndpointStatus
	// Verified is true once a test delivery to the current URL was acknowledged
	// and no suspension has happened since.
	Verified bool
}

// NewEndpoint is a freshly registered endpoint: it waits for verification (45.5).
func NewEndpoint() Endpoint { return Endpoint{Status: EndpointPendingVerification} }

// Apply returns the endpoint after ev, or ErrTransition.
func (e Endpoint) Apply(ev EndpointEvent) (Endpoint, error) {
	if e.Status == EndpointRevoked {
		return e, fmt.Errorf("%w: endpoint is revoked", ErrTransition)
	}
	switch ev {
	case Verified:
		switch e.Status {
		case EndpointPendingVerification, EndpointSuspended, EndpointActive:
			return Endpoint{Status: EndpointActive, Verified: true}, nil
		}
	case Disable:
		switch e.Status {
		case EndpointPendingVerification, EndpointActive, EndpointSuspended:
			return Endpoint{Status: EndpointDisabled, Verified: e.Verified}, nil
		}
	case Enable:
		if e.Status == EndpointDisabled {
			if e.Verified {
				return Endpoint{Status: EndpointActive, Verified: true}, nil
			}
			return Endpoint{Status: EndpointPendingVerification}, nil
		}
	case Suspend:
		if e.Status == EndpointActive {
			return Endpoint{Status: EndpointSuspended}, nil
		}
	case URLChanged:
		if e.Status == EndpointDisabled {
			return Endpoint{Status: EndpointDisabled}, nil
		}
		return Endpoint{Status: EndpointPendingVerification}, nil
	case Revoke:
		return Endpoint{Status: EndpointRevoked}, nil
	}
	return e, fmt.Errorf("%w: %s from %s", ErrTransition, ev, e.Status)
}

// ReceivesEvents reports whether subscribed events are delivered to the endpoint.
func (e Endpoint) ReceivesEvents() bool { return e.Status == EndpointActive }

// ReceivesTests reports whether test events are delivered to the endpoint
// (to verify it, or to resume it after a suspension).
func (e Endpoint) ReceivesTests() bool {
	return e.Status == EndpointPendingVerification || e.Status == EndpointActive || e.Status == EndpointSuspended
}
