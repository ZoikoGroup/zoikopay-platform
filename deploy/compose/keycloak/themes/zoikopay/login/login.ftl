<#import "template.ftl" as layout>
<#-- Sign in: email and password on one screen, the old console look (7d73486). -->
<#assign loginError = messagesPerField.existsError('username','password')>
<@layout.registrationLayout displayMessage=!loginError displayInfo=(realm.password && realm.registrationAllowed && !registrationDisabled??) tabs="login"; section>
  <#if section = "header">
    ${msg("zpSignInTitle")}
  <#elseif section = "lead">
    <p class="zp-lead">${msg("zpSignInLead")}</p>
  <#elseif section = "form">
    <#if loginError>
      <div class="zp-alert zp-alert--error" id="input-error" role="alert">
        ${kcSanitize(messagesPerField.getFirstError('username','password'))?no_esc}
      </div>
    </#if>
    <#if realm.password>
      <form id="kc-form-login" class="zp-form" action="${url.loginAction}" method="post"<#if !usernameHidden??> data-zp-signin</#if>>
        <#if !usernameHidden??>
          <div class="zp-field">
            <label class="zp-label" for="username">${msg("zpEmailOrUsername")}</label>
            <input id="username" class="zp-input" name="username" type="text" value="${(login.username!'')}"
                   placeholder="${msg("zpEmailPlaceholder")}" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" autofocus
                   <#if loginError>aria-invalid="true" aria-describedby="input-error"</#if>>
          </div>
        </#if>

        <div class="zp-field">
          <label class="zp-label" for="password">${msg("password")}</label>
          <div class="zp-password">
            <input id="password" class="zp-input" name="password" type="password" autocomplete="current-password"
                   placeholder="${msg("zpPasswordPlaceholder")}"
                   <#if usernameHidden??>autofocus</#if><#if loginError> aria-invalid="true" aria-describedby="input-error"</#if>>
            <button type="button" class="zp-toggle" data-zp-toggle-password="password" aria-controls="password" hidden
                    aria-label="${msg("zpShowPassword")}" data-zp-show-label="${msg("zpShowPassword")}" data-zp-hide-label="${msg("zpHidePassword")}"
                    data-zp-show-text="${msg("zpShow")}" data-zp-hide-text="${msg("zpHide")}">${msg("zpShow")}</button>
          </div>
        </div>

        <div class="zp-options">
          <#if !usernameHidden??>
            <div class="zp-check" data-zp-remember hidden>
              <input id="zp-remember-email" class="zp-checkbox" type="checkbox">
              <label for="zp-remember-email">${msg("zpRememberEmail")}</label>
            </div>
          </#if>
          <#if realm.resetPasswordAllowed>
            <a class="zp-link zp-forgot" href="${url.loginResetCredentialsUrl}">${msg("doForgotPassword")}</a>
          </#if>
        </div>

        <input type="hidden" id="id-hidden-input" name="credentialId"<#if auth.selectedCredential?has_content> value="${auth.selectedCredential}"</#if>>
        <button type="submit" id="kc-login" class="zp-button zp-button--primary">
          ${msg("doLogIn")}
          <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
        </button>
      </form>
    </#if>
  <#elseif section = "info">
    <p class="zp-switch">${msg("noAccount")} <a class="zp-link" href="${url.registrationUrl}">${msg("doRegister")}</a></p>
  <#elseif section = "socialProviders">
    <#-- Shown only when Zoiko iD has a provider connected (Q41: hidden until then). -->
    <#if realm.password && social.providers?? && social.providers?has_content>
      <div class="zp-divider"><span>${msg("zpOr")}</span></div>
      <ul class="zp-social">
        <#list social.providers as p>
          <li><a id="social-${p.alias}" class="zp-button zp-button--secondary" href="${p.loginUrl}">${msg("zpContinueWith", p.displayName!p.alias)}</a></li>
        </#list>
      </ul>
    </#if>
  </#if>
</@layout.registrationLayout>
