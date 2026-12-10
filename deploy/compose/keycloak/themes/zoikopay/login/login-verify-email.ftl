<#import "template.ftl" as layout>
<#-- "Verify your email" after Create account. The link in the email finishes it. -->
<@layout.registrationLayout displayInfo=true; section>
  <#if section = "header">
    ${msg("emailVerifyTitle")}
  <#elseif section = "form">
    <p class="zp-lead">
      ${msg("zpVerifySent")}
      <#if verifyEmail??><strong>${verifyEmail}</strong><#elseif user?? && user.email??><strong>${user.email}</strong></#if>.
    </p>
    <p>${msg("zpVerifyNext")}</p>
    <p class="zp-hint">${msg("zpNoAccessNotice")}</p>
  <#elseif section = "info">
    <p>${msg("zpVerifyResendIntro")} <a class="zp-link" href="${url.loginAction}">${msg("zpVerifyResend")}</a></p>
  </#if>
</@layout.registrationLayout>
