<#--
  Zoiko Pay login theme: the one sign-in page for everyone (ADR 0008,
  OPEN_QUESTIONS Q41). Logo top left, a white card centred on a soft gradient,
  and a footer with copyright and legal links. Pages Keycloak provides from the
  base theme (errors, info, expired page) use this layout too.
-->
<#macro registrationLayout bodyClass="" displayInfo=false displayMessage=true displayRequiredFields=false>
<!DOCTYPE html>
<html class="zp-html" lang="<#if locale??>${locale.currentLanguageTag}<#else>en</#if>">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="color-scheme" content="light">
  <title><#nested "header"> | ${msg("zpProductName")}</title>
  <link rel="icon" type="image/svg+xml" href="${url.resourcesPath}/img/logo.svg">
  <link rel="stylesheet" href="${url.resourcesPath}/css/zoikopay.css">
  <script src="${url.resourcesPath}/js/zoikopay.js" defer></script>
</head>
<body class="zp-body ${bodyClass}">
  <a class="zp-skip" href="#zp-main">${msg("zpSkipToContent")}</a>
  <header class="zp-header">
    <img class="zp-logo" src="${url.resourcesPath}/img/logo.svg" alt="Zoiko Pay" width="160" height="35">
    <span class="zp-env" title="${msg("zpEnvironmentHint")}">${msg("zpEnvironment")}</span>
  </header>

  <main id="zp-main" class="zp-main" tabindex="-1">
    <div class="zp-card">
      <h1 class="zp-title" id="kc-page-title"><#nested "header"></h1>

      <#if auth?has_content && auth.showUsername() && !auth.showResetCredentials()>
        <#nested "show-username">
        <p class="zp-identity" id="kc-username">
          <span>${msg("zpSigningInAs")}</span>
          <strong id="kc-attempted-username">${auth.attemptedUsername}</strong>
          <a class="zp-link" id="reset-login" href="${url.loginRestartFlowUrl}">${msg("zpNotYou")}</a>
        </p>
      </#if>

      <#if displayRequiredFields>
        <p class="zp-hint"><span class="zp-required" aria-hidden="true">*</span> ${msg("requiredFields")}</p>
      </#if>

      <#if displayMessage && message?has_content && (message.type != 'warning' || !isAppInitiatedAction??)>
        <div class="zp-alert zp-alert--${message.type}" <#if message.type = 'error' || message.type = 'warning'>role="alert"<#else>role="status"</#if>>
          ${kcSanitize(message.summary)?no_esc}
        </div>
      </#if>

      <#nested "form">

      <#if auth?has_content && auth.showTryAnotherWayLink()>
        <form id="kc-select-try-another-way-form" class="zp-form" action="${url.loginAction}" method="post">
          <input type="hidden" name="tryAnotherWay" value="on">
          <button type="submit" class="zp-button zp-button--secondary">${msg("doTryAnotherWay")}</button>
        </form>
      </#if>

      <#nested "socialProviders">

      <#if displayInfo>
        <div class="zp-info" id="kc-info">
          <#nested "info">
        </div>
      </#if>
    </div>
  </main>

  <footer class="zp-footer">
    <p class="zp-copyright">&copy; ${.now?string("yyyy")} ${msg("zpProductName")}</p>
    <nav class="zp-legal" aria-label="${msg("zpLegalLinks")}">
      <#-- Placeholders until Legal publishes the pages (Q41). -->
      <a class="zp-link" href="#">${msg("privacyLink")}</a>
      <a class="zp-link" href="#">${msg("termsLink")}</a>
    </nav>
  </footer>
</body>
</html>
</#macro>
