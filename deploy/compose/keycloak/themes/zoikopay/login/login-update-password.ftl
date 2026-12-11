<#import "template.ftl" as layout>
<#-- New password: after "Forgot password" and for "Change password" in console Settings (kc_action=UPDATE_PASSWORD). -->
<@layout.registrationLayout displayMessage=!messagesPerField.existsError('password','password-confirm'); section>
  <#if section = "header">
    ${msg("updatePasswordTitle")}
  <#elseif section = "form">
    <form id="kc-passwd-update-form" class="zp-form" action="${url.loginAction}" method="post">
      <div class="zp-field">
        <label class="zp-label" for="password-new">${msg("passwordNew")}</label>
        <div class="zp-password">
          <input id="password-new" class="zp-input" name="password-new" type="password" autocomplete="new-password" autofocus
                 aria-describedby="zp-strength<#if messagesPerField.existsError('password')> input-error-password</#if>"
                 <#if messagesPerField.existsError('password','password-confirm')>aria-invalid="true"</#if>>
          <button type="button" class="zp-toggle" data-zp-toggle-password="password-new" aria-controls="password-new" hidden
                  aria-label="${msg("zpShowPassword")}" data-zp-show-label="${msg("zpShowPassword")}" data-zp-hide-label="${msg("zpHidePassword")}"
                  data-zp-show-text="${msg("zpShow")}" data-zp-hide-text="${msg("zpHide")}">${msg("zpShow")}</button>
        </div>
        <#if messagesPerField.existsError('password')>
          <p class="zp-field-error" id="input-error-password">${kcSanitize(messagesPerField.get('password'))?no_esc}</p>
        </#if>
        <div class="zp-strength" id="zp-strength" data-zp-strength="password-new" data-zp-strength-prefix="${msg("zpStrengthPrefix")}"
             data-zp-level-1="${msg("zpStrengthWeak")}" data-zp-level-2="${msg("zpStrengthFair")}"
             data-zp-level-3="${msg("zpStrengthGood")}" data-zp-level-4="${msg("zpStrengthStrong")}">
          <div class="zp-strength-meter" aria-hidden="true"><div class="zp-strength-bar" data-zp-strength-bar></div></div>
          <p class="zp-strength-text" data-zp-strength-text aria-live="polite"></p>
          <ul class="zp-rules" aria-label="${msg("zpPasswordRules")}">
            <li data-zp-rule="length">${msg("zpRuleLength")}</li>
            <li data-zp-rule="upper">${msg("zpRuleUpper")}</li>
            <li data-zp-rule="lower">${msg("zpRuleLower")}</li>
            <li data-zp-rule="digit">${msg("zpRuleDigit")}</li>
            <li data-zp-rule="symbol">${msg("zpRuleSymbol")}</li>
          </ul>
        </div>
      </div>

      <div class="zp-field">
        <label class="zp-label" for="password-confirm">${msg("passwordConfirm")}</label>
        <input id="password-confirm" class="zp-input" name="password-confirm" type="password" autocomplete="new-password"
               data-zp-match="password-new" aria-describedby="zp-match<#if messagesPerField.existsError('password-confirm')> input-error-password-confirm</#if>"
               <#if messagesPerField.existsError('password-confirm')>aria-invalid="true"</#if>>
        <p class="zp-match" id="zp-match" data-zp-match-message aria-live="polite"
           data-zp-match-text="${msg("zpPasswordsMatch")}" data-zp-mismatch-text="${msg("zpPasswordsDiffer")}"></p>
        <#if messagesPerField.existsError('password-confirm')>
          <p class="zp-field-error" id="input-error-password-confirm">${kcSanitize(messagesPerField.get('password-confirm'))?no_esc}</p>
        </#if>
      </div>

      <div class="zp-check">
        <input id="logout-sessions" class="zp-checkbox" name="logout-sessions" type="checkbox" value="on" checked>
        <label for="logout-sessions">${msg("logoutOtherSessions")}</label>
      </div>

      <div class="zp-actions">
        <button type="submit" class="zp-button zp-button--primary">${msg("zpSavePassword")}</button>
        <#if isAppInitiatedAction??>
          <button type="submit" class="zp-button zp-button--secondary" name="cancel-aia" value="true">${msg("doCancel")}</button>
        </#if>
      </div>
    </form>
  </#if>
</@layout.registrationLayout>
