<#--
  Zoiko Pay login theme: the one sign-in page for everyone (ADR 0008,
  OPEN_QUESTIONS Q41). The look is the console sign-in page on main before
  the move to Keycloak (commit 7d73486): a navy campaign panel with the
  office photo on the left, a white card on the right. Pages Keycloak
  provides from the base theme (errors, info, expired page) use it too.
  tabs: "login" or "register" shows the Log in | Register tabs.
  layout: "split" (the sign-in look) or "compact" for the email pages (Verify
  your email, Change your email, Email verified; Q42): a small top bar with
  the page's ✕ (section "close") and the title, then one centred column.
-->
<#macro zpMessage displayMessage>
  <#if displayMessage && message?has_content && (message.type != 'warning' || !isAppInitiatedAction??)>
    <div class="zp-alert zp-alert--${message.type}" <#if message.type = 'error' || message.type = 'warning'>role="alert"<#else>role="status"</#if>>
      ${kcSanitize(message.summary)?no_esc}
    </div>
  </#if>
</#macro>
<#macro registrationLayout bodyClass="" displayInfo=false displayMessage=true displayRequiredFields=false tabs="" layout="split">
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
<body class="zp-body ${bodyClass}<#if layout = "compact"> zp-body--compact</#if>">
  <a class="zp-skip" href="#zp-main">${msg("zpSkipToContent")}</a>
  <#if layout = "compact">
  <header class="zp-topbar">
    <#nested "close">
    <span class="zp-topbar-title"><#nested "header"></span>
    <span class="zp-env zp-env--light" title="${msg("zpEnvironmentHint")}">${msg("zpEnvironment")}</span>
  </header>
  <main id="zp-main" class="zp-compact" tabindex="-1">
    <div class="zp-compact-col">
      <img class="zp-compact-logo" src="${url.resourcesPath}/img/logo.svg" alt="Zoiko Pay" width="160" height="35">
      <h1 class="zp-title" id="kc-page-title"><#nested "header"></h1>
      <#nested "lead">
      <@zpMessage displayMessage=displayMessage />
      <#nested "form">
      <p class="zp-sandbox-note">${msg("zpSandboxNote")}</p>
    </div>
  </main>
  <#else>
  <div class="zp-layout">
    <section class="zp-art" aria-label="${msg("zpArtLabel")}">
      <div class="zp-art-brand">
        <img class="zp-logo" src="${url.resourcesPath}/img/logo-light.svg" alt="Zoiko Pay" width="285" height="62">
        <span class="zp-env" title="${msg("zpEnvironmentHint")}">${msg("zpEnvironment")}</span>
      </div>
      <div class="zp-hero">
        <h2 class="zp-hero-title">${msg("zpHeroLine1")}<br><span>${msg("zpHeroLine2")}</span></h2>
        <p class="zp-hero-text">${msg("zpHeroText")}</p>
        <ul class="zp-features">
          <li class="zp-feature">
            <span class="zp-feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/></svg></span>
            <span>${msg("zpFeatureOrchestration")}</span>
          </li>
          <li class="zp-feature">
            <span class="zp-feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/></svg></span>
            <span>${msg("zpFeatureReconciliation")}</span>
          </li>
          <li class="zp-feature">
            <span class="zp-feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v16"/><path d="M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z"/></svg></span>
            <span>${msg("zpFeatureLedger")}</span>
          </li>
          <li class="zp-feature">
            <span class="zp-feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg></span>
            <span>${msg("zpFeatureJurisdiction")}</span>
          </li>
        </ul>
      </div>
      <div class="zp-evidence">
        <h3 class="zp-evidence-title">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg>
          ${msg("zpEvidenceTitle")}
          <span class="zp-evidence-badge">${msg("zpEvidenceBadge")}</span>
        </h3>
        <p class="zp-evidence-text">${msg("zpEvidenceText")}</p>
        <ol class="zp-evidence-steps">
          <#list ["zpStepAuthorized", "zpStepCaptured", "zpStepSettled", "zpStepReconciled"] as step>
            <li>
              <svg aria-hidden="true" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
              <span>${msg(step)}</span>
              <small>${msg("zpStepIllustrative")}</small>
            </li>
          </#list>
        </ol>
      </div>
    </section>

    <main id="zp-main" class="zp-panel" tabindex="-1">
      <div class="zp-card">
        <#if tabs?has_content && realm.registrationAllowed && !registrationDisabled??>
          <nav class="zp-tabs" aria-label="${msg("zpAccountTabs")}">
            <a class="zp-tab" href="${url.loginUrl}"<#if tabs = "login"> aria-current="page"</#if>>${msg("zpTabLogin")}</a>
            <a class="zp-tab" href="${url.registrationUrl}"<#if tabs = "register"> aria-current="page"</#if>>${msg("zpTabRegister")}</a>
          </nav>
        </#if>

        <div class="zp-heading">
          <h1 class="zp-title" id="kc-page-title"><#nested "header"></h1>
          <#nested "lead">
        </div>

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

        <@zpMessage displayMessage=displayMessage />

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

        <p class="zp-protected">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg>
          ${msg("zpProtected")}
        </p>
        <p class="zp-sandbox-note">${msg("zpSandboxNote")}</p>

        <footer class="zp-footer">
          <span>${msg("zpFooterOps")}</span>
          <span>${msg("zpFooterSecure")}</span>
          <span class="zp-copyright">&copy; ${.now?string("yyyy")} ${msg("zpProductName")}</span>
          <nav class="zp-legal" aria-label="${msg("zpLegalLinks")}">
            <#-- Placeholders until Legal publishes the pages (Q41). -->
            <a class="zp-link" href="#">${msg("privacyLink")}</a>
            <a class="zp-link" href="#">${msg("termsLink")}</a>
          </nav>
        </footer>
      </div>
    </main>
  </div>
  </#if>
</body>
</html>
</#macro>
