<#import "template.ftl" as layout>
<#--
  Register: email, full name, country and password (OPEN_QUESTIONS Q42; Q41
  41.6 asked no country). The email is the username. Registering signs the
  person in at once; the console then creates their TEST sandbox in this
  country. The email is verified later, from the dashboard.
-->
<#assign emailValue = (profile.attributesByName.email.value)!''>
<#assign nameValue = (profile.attributesByName.firstName.value)!''>
<#assign countryValue = (profile.attributesByName.country.value)!''>
<#-- Every ISO 3166-1 country, sorted by English name (names: zpCountry_XX in messages_en.properties). -->
<#assign countries = [
  "AF", "AX", "AL", "DZ", "AS", "AD", "AO", "AI", "AQ", "AG", "AR", "AM", "AW", "AU", "AT", "AZ", "BS", "BH", "BD",
  "BB", "BY", "BE", "BZ", "BJ", "BM", "BT", "BO", "BA", "BW", "BV", "BR", "IO", "VG", "BN", "BG", "BF", "BI", "KH",
  "CM", "CA", "CV", "BQ", "KY", "CF", "TD", "CL", "CN", "CX", "CC", "CO", "KM", "CG", "CD", "CK", "CR", "CI", "HR",
  "CU", "CW", "CY", "CZ", "DK", "DJ", "DM", "DO", "EC", "EG", "SV", "GQ", "ER", "EE", "SZ", "ET", "FK", "FO", "FJ",
  "FI", "FR", "GF", "PF", "TF", "GA", "GM", "GE", "DE", "GH", "GI", "GR", "GL", "GD", "GP", "GU", "GT", "GG", "GN",
  "GW", "GY", "HT", "HM", "HN", "HK", "HU", "IS", "IN", "ID", "IR", "IQ", "IE", "IM", "IL", "IT", "JM", "JP", "JE",
  "JO", "KZ", "KE", "KI", "KW", "KG", "LA", "LV", "LB", "LS", "LR", "LY", "LI", "LT", "LU", "MO", "MG", "MW", "MY",
  "MV", "ML", "MT", "MH", "MQ", "MR", "MU", "YT", "MX", "FM", "MD", "MC", "MN", "ME", "MS", "MA", "MZ", "MM", "NA",
  "NR", "NP", "NL", "NC", "NZ", "NI", "NE", "NG", "NU", "NF", "KP", "MK", "MP", "NO", "OM", "PK", "PW", "PS", "PA",
  "PG", "PY", "PE", "PH", "PN", "PL", "PT", "PR", "QA", "RE", "RO", "RU", "RW", "WS", "SM", "ST", "SA", "SN", "RS",
  "SC", "SL", "SG", "SX", "SK", "SI", "SB", "SO", "ZA", "GS", "KR", "SS", "ES", "LK", "BL", "SH", "KN", "LC", "MF",
  "PM", "VC", "SD", "SR", "SJ", "SE", "CH", "SY", "TW", "TJ", "TZ", "TH", "TL", "TG", "TK", "TO", "TT", "TN", "TR",
  "TM", "TC", "TV", "UM", "VI", "UG", "UA", "AE", "GB", "US", "UY", "UZ", "VU", "VA", "VE", "VN", "WF", "EH", "YE",
  "ZM", "ZW"
]>
<@layout.registrationLayout displayMessage=messagesPerField.exists('global') tabs="register"; section>
  <#if section = "header">
    ${msg("registerTitle")}
  <#elseif section = "lead">
    <p class="zp-lead">${msg("zpRegisterLead")}</p>
  <#elseif section = "form">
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

      <div class="zp-field">
        <label class="zp-label" for="country">${msg("zpCountry")}</label>
        <select id="country" class="zp-input zp-select" name="country" autocomplete="country-name" required
                <#if messagesPerField.existsError('country')>aria-invalid="true" aria-describedby="input-error-country"</#if>>
          <option value=""<#if !countryValue?has_content> selected</#if>>${msg("zpChooseCountry")}</option>
          <#list countries as code>
            <option value="${code}"<#if countryValue == code> selected</#if>>${msg("zpCountry_" + code)}</option>
          </#list>
        </select>
        <#if messagesPerField.existsError('country')>
          <p class="zp-field-error" id="input-error-country">${kcSanitize(messagesPerField.get('country'))?no_esc}</p>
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
                 data-zp-match="password" aria-describedby="zp-match<#if messagesPerField.existsError('password-confirm')> input-error-password-confirm</#if>"
                 <#if messagesPerField.existsError('password-confirm')>aria-invalid="true"</#if>>
          <p class="zp-match" id="zp-match" data-zp-match-message aria-live="polite"
             data-zp-match-text="${msg("zpPasswordsMatch")}" data-zp-mismatch-text="${msg("zpPasswordsDiffer")}"></p>
          <#if messagesPerField.existsError('password-confirm')>
            <p class="zp-field-error" id="input-error-password-confirm">${kcSanitize(messagesPerField.get('password-confirm'))?no_esc}</p>
          </#if>
        </div>
      </#if>

      <p class="zp-hint">${msg("zpSandboxNotice")}</p>
      <button type="submit" class="zp-button zp-button--primary">${msg("zpCreateAccount")}</button>
    </form>
    <p class="zp-switch">${msg("zpHaveAccount")} <a class="zp-link" href="${url.loginUrl}">${msg("zpSignInLink")}</a></p>
  </#if>
</@layout.registrationLayout>
