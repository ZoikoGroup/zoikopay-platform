<#import "template.ftl" as layout>
<#--
  Change your email (OPEN_QUESTIONS Q42): Keycloak's update-email action
  (kc_action=UPDATE_EMAIL), opened from the console. Compact layout like
  Verify your email: ✕ in the top bar goes back to the dashboard. The new
  address is not verified; the dashboard asks for it to be verified again.
-->
<@layout.registrationLayout layout="compact" displayMessage=!messagesPerField.existsError('email'); section>
  <#if section = "header">
    ${msg("zpChangeEmailTitle")}
  <#elseif section = "close">
    <#if isAppInitiatedAction??>
      <form class="zp-close-form" action="${url.loginAction}" method="post">
        <button type="submit" class="zp-close" name="cancel-aia" value="true" formnovalidate aria-label="${msg("zpClose")}"><svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
      </form>
    <#else>
      <a class="zp-close" href="${(client.baseUrl)!'/'}" aria-label="${msg("zpClose")}"><svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></a>
    </#if>
  <#elseif section = "lead">
    <p class="zp-sentence">${msg("zpChangeEmailLead")}</p>
  <#elseif section = "form">
    <form id="kc-update-email-form" class="zp-form" action="${url.loginAction}" method="post">
      <div class="zp-field">
        <label class="zp-label" for="email">${msg("zpNewEmail")}</label>
        <input id="email" class="zp-input" name="email" type="email" value="${(profile.attributesByName.email.value)!''}" autocomplete="email"
               autocapitalize="none" autocorrect="off" spellcheck="false" autofocus
               <#if messagesPerField.existsError('email')>aria-invalid="true" aria-describedby="input-error-email"</#if>>
        <#if messagesPerField.existsError('email')>
          <p class="zp-field-error" id="input-error-email">${kcSanitize(messagesPerField.get('email'))?no_esc}</p>
        </#if>
      </div>
      <div class="zp-actions zp-actions--row">
        <button type="submit" class="zp-button zp-button--primary">${msg("zpSaveEmail")}</button>
      </div>
    </form>
  </#if>
</@layout.registrationLayout>
