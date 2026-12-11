<#import "template.ftl" as layout>
<#-- Verify your email (OPEN_QUESTIONS Q42). The console starts this page as an application-initiated
     action (kc_action=VERIFY_EMAIL) from the Setup guide or Verify your business. Compact layout: a small
     top bar (✕ back to the dashboard, and the title), a centred heading, one sentence with the address and
     "change your email", then Open Gmail (filled, Gmail addresses only) and Resend email (outlined) side by side.
     Keycloak first shows a "Send email" form; zoikopay.js submits it once on load (data-zp-autosend), so the
     person sees "We sent a verification link" straight away. Without JavaScript the Send button still works.
     The link in the email marks the address verified and shows info.ftl ("Email verified", Done). -->
<#if verifyEmail??><#assign address = verifyEmail><#else><#assign address = (user.email)!''></#if>
<#assign lower = address?lower_case>
<#assign gmail = lower?ends_with("@gmail.com") || lower?ends_with("@googlemail.com")>
<@layout.registrationLayout layout="compact"; section>
  <#if section = "header">
    ${msg("emailVerifyTitle")}
  <#elseif section = "close">
    <#if isAppInitiatedAction??>
      <form class="zp-close-form" action="${url.loginAction}" method="post">
        <button type="submit" class="zp-close" name="cancel-aia" value="true" formnovalidate aria-label="${msg("zpClose")}"><svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
      </form>
    <#else>
      <a class="zp-close" href="${(client.baseUrl)!'/'}" aria-label="${msg("zpClose")}"><svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></a>
    </#if>
  <#elseif section = "form">
    <p class="zp-sentence"><#if verifyEmail??>${msg("zpVerifySent")}<#else>${msg("zpVerifyAbout")}</#if> <strong class="zp-address">${address}</strong>. ${msg("zpVerifySentence")} <a class="zp-link" href="${(client.baseUrl)!'/'}change-email">${msg("zpChangeYourEmail")}</a>.</p>
    <div class="zp-actions zp-actions--row">
      <#if gmail>
        <a class="zp-button zp-button--primary" href="https://mail.google.com/" target="_blank" rel="noopener noreferrer">${msg("zpOpenGmail")}</a>
      </#if>
      <#if isAppInitiatedAction??>
        <form id="kc-verify-email-form" class="zp-inline-form" action="${url.loginAction}" method="post"<#if !verifyEmail??> data-zp-autosend</#if>>
          <button type="submit" class="zp-button <#if gmail>zp-button--secondary<#else>zp-button--primary</#if>"><#if verifyEmail??>${msg("zpResendEmail")}<#else>${msg("zpSendEmail")}</#if></button>
        </form>
      <#else>
        <a class="zp-button <#if gmail>zp-button--secondary<#else>zp-button--primary</#if>" href="${url.loginAction}">${msg("zpResendEmail")}</a>
      </#if>
    </div>
  </#if>
</@layout.registrationLayout>
