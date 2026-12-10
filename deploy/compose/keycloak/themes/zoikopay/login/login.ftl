<#import "template.ftl" as layout>
<#assign loginError = messagesPerField.existsError('username','password')>
<@layout.registrationLayout displayMessage=!loginError displayInfo=(realm.password && realm.registrationAllowed && !registrationDisabled??); section>
  <#if section = "header">
    ${msg("zpSignInTitle")}
  <#elseif section = "form">
    <#if loginError>
      <div class="zp-alert zp-alert--error" id="input-error" role="alert">
        ${kcSanitize(messagesPerField.getFirstError('username','password'))?no_esc}
      </div>
    </#if>
    <#if realm.password>
      <form id="kc-form-login" class="zp-form" action="${url.loginAction}" method="post"
            <#if !usernameHidden??>data-zp-steps data-zp-email-required="${msg("zpEmailRequired")}"<#if login.username?has_content> data-zp-start="password"</#if></#if>>
        <#if !usernameHidden??>
          <div class="zp-step" data-zp-step="email">
            <div class="zp-field">
              <label class="zp-label" for="username">${msg("zpEmailOrUsername")}</label>
              <input id="username" class="zp-input" name="username" type="text" value="${(login.username!'')}"
                     autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" autofocus
                     aria-describedby="zp-email-error<#if loginError> input-error</#if>"<#if loginError> aria-invalid="true"</#if>>
              <p class="zp-field-error" id="zp-email-error" data-zp-email-error role="alert" hidden></p>
            </div>
            <div class="zp-check" data-zp-remember hidden>
              <input id="zp-remember-email" class="zp-checkbox" type="checkbox">
              <label for="zp-remember-email">${msg("zpRememberEmail")}</label>
            </div>
            <button type="button" class="zp-button zp-button--primary" data-zp-next hidden>${msg("zpContinue")}</button>
          </div>
        </#if>

        <div class="zp-step" data-zp-step="password">
          <#if !usernameHidden??>
            <p class="zp-identity" data-zp-identity hidden>
              <span>${msg("zpSigningInAs")}</span>
              <strong data-zp-email-display></strong>
              <button type="button" class="zp-link-button" data-zp-back hidden>${msg("zpUseDifferentEmail")}</button>
            </p>
          </#if>
          <div class="zp-field">
            <div class="zp-label-row">
              <label class="zp-label" for="password">${msg("password")}</label>
              <#if realm.resetPasswordAllowed>
                <a class="zp-link" href="${url.loginResetCredentialsUrl}">${msg("doForgotPassword")}</a>
              </#if>
            </div>
            <div class="zp-password">
              <input id="password" class="zp-input" name="password" type="password" autocomplete="current-password"
                     <#if usernameHidden??>autofocus</#if><#if loginError> aria-invalid="true" aria-describedby="input-error"</#if>>
              <button type="button" class="zp-toggle" data-zp-toggle-password="password" aria-controls="password" hidden
                      aria-label="${msg("zpShowPassword")}" data-zp-show-label="${msg("zpShowPassword")}" data-zp-hide-label="${msg("zpHidePassword")}"
                      data-zp-show-text="${msg("zpShow")}" data-zp-hide-text="${msg("zpHide")}">${msg("zpShow")}</button>
            </div>
          </div>
          <input type="hidden" id="id-hidden-input" name="credentialId"<#if auth.selectedCredential?has_content> value="${auth.selectedCredential}"</#if>>
          <button type="submit" id="kc-login" class="zp-button zp-button--primary">${msg("doLogIn")}</button>
        </div>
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
