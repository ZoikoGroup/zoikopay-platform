<#import "template.ftl" as layout>
<#-- Forgot password. The reply never says whether an account exists (02-02 WF-001). -->
<@layout.registrationLayout displayInfo=true displayMessage=!messagesPerField.existsError('username'); section>
  <#if section = "header">
    ${msg("emailForgotTitle")}
  <#elseif section = "lead">
    <p class="zp-lead">${msg("zpResetLead")}</p>
  <#elseif section = "form">
    <form id="kc-reset-password-form" class="zp-form" action="${url.loginAction}" method="post">
      <div class="zp-field">
        <label class="zp-label" for="username">${msg("zpEmailOrUsername")}</label>
        <input id="username" class="zp-input" name="username" type="text" value="${(auth.attemptedUsername)!''}"
               autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" autofocus
               <#if messagesPerField.existsError('username')>aria-invalid="true" aria-describedby="input-error-username"</#if>>
        <#if messagesPerField.existsError('username')>
          <p class="zp-field-error" id="input-error-username">${kcSanitize(messagesPerField.get('username'))?no_esc}</p>
        </#if>
      </div>
      <button type="submit" class="zp-button zp-button--primary">${msg("zpSendResetLink")}</button>
    </form>
    <p class="zp-switch"><a class="zp-link" href="${url.loginUrl}">${msg("backToLogin")}</a></p>
  <#elseif section = "info">
    <p>${msg("emailInstruction")}</p>
  </#if>
</@layout.registrationLayout>
