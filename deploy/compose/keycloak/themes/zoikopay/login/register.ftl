<#import "template.ftl" as layout>
<#--
  Create account: email, full name and password only (Q41). The email is the
  username. A new account has no access until an owner invites the person or
  a role request is approved (OPEN_QUESTIONS Q36, 36.5 and 36.10).
-->
<#assign emailValue = (profile.attributesByName.email.value)!''>
<#assign nameValue = (profile.attributesByName.firstName.value)!''>
<@layout.registrationLayout displayMessage=messagesPerField.exists('global'); section>
  <#if section = "header">
    ${msg("registerTitle")}
  <#elseif section = "form">
    <p class="zp-lead">${msg("zpRegisterLead")}</p>
    <form id="kc-register-form" class="zp-form" action="${url.registrationAction}" method="post">
      <div class="zp-field">
        <label class="zp-label" for="email">${msg("email")}</label>
        <input id="email" class="zp-input" name="email" type="email" value="${emailValue}" autocomplete="email"
               autocapitalize="none" autocorrect="off" spellcheck="false" autofocus
               <#if messagesPerField.existsError('email','username')>aria-invalid="true" aria-describedby="input-error-email"</#if>>
        <#if messagesPerField.existsError('email','username')>
          <p class="zp-field-error" id="input-error-email">${kcSanitize(messagesPerField.getFirstError('email','username'))?no_esc}</p>
        </#if>
      </div>

      <div class="zp-field">
        <label class="zp-label" for="firstName">${msg("fullName")}</label>
        <input id="firstName" class="zp-input" name="firstName" type="text" value="${nameValue}" autocomplete="name"
               <#if messagesPerField.existsError('firstName')>aria-invalid="true" aria-describedby="input-error-firstName"</#if>>
        <#if messagesPerField.existsError('firstName')>
          <p class="zp-field-error" id="input-error-firstName">${kcSanitize(messagesPerField.get('firstName'))?no_esc}</p>
        </#if>
      </div>

      <#if passwordRequired??>
        <div class="zp-field">
          <label class="zp-label" for="password">${msg("password")}</label>
          <div class="zp-password">
            <input id="password" class="zp-input" name="password" type="password" autocomplete="new-password"
                   aria-describedby="zp-strength<#if messagesPerField.existsError('password')> input-error-password</#if>"
                   <#if messagesPerField.existsError('password')>aria-invalid="true"</#if>>
            <button type="button" class="zp-toggle" data-zp-toggle-password="password" aria-controls="password" hidden
                    aria-label="${msg("zpShowPassword")}" data-zp-show-label="${msg("zpShowPassword")}" data-zp-hide-label="${msg("zpHidePassword")}"
                    data-zp-show-text="${msg("zpShow")}" data-zp-hide-text="${msg("zpHide")}">${msg("zpShow")}</button>
          </div>
          <#if messagesPerField.existsError('password')>
            <p class="zp-field-error" id="input-error-password">${kcSanitize(messagesPerField.get('password'))?no_esc}</p>
          </#if>
          <div class="zp-strength" id="zp-strength" data-zp-strength="password" data-zp-strength-prefix="${msg("zpStrengthPrefix")}"
               data-zp-level-1="${msg("zpStrengthWeak")}" data-zp-level-2="${msg("zpStrengthFair")}"
               data-zp-level-3="${msg("zpStrengthGood")}" data-zp-level-4="${msg("zpStrengthStrong")}">
            <div class="zp-strength-meter" aria-hidden="true"><div class="zp-strength-bar" data-zp-strength-bar></div></div>
            <p class="zp-strength-text" data-zp-strength-text aria-live="polite"></p>
            <ul class="zp-rules">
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
                 data-zp-match="password" aria-describedby="zp-match<#if messagesPerField.existsError('password-confirm')> input-error-password-confirm</#if>"
                 <#if messagesPerField.existsError('password-confirm')>aria-invalid="true"</#if>>
          <p class="zp-match" id="zp-match" data-zp-match-message aria-live="polite"
             data-zp-match-text="${msg("zpPasswordsMatch")}" data-zp-mismatch-text="${msg("zpPasswordsDiffer")}"></p>
          <#if messagesPerField.existsError('password-confirm')>
            <p class="zp-field-error" id="input-error-password-confirm">${kcSanitize(messagesPerField.get('password-confirm'))?no_esc}</p>
          </#if>
        </div>
      </#if>

      <p class="zp-hint">${msg("zpNoAccessNotice")}</p>
      <button type="submit" class="zp-button zp-button--primary">${msg("doRegister")}</button>
    </form>
    <p class="zp-switch">${msg("zpHaveAccount")} <a class="zp-link" href="${url.loginUrl}">${msg("zpSignInLink")}</a></p>
  </#if>
</@layout.registrationLayout>
