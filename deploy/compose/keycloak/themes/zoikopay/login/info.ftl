<#import "template.ftl" as layout>
<#--
  Keycloak's information page in the Zoiko Pay look, for example "Email
  verified" when the link in the email is opened (Q42). Compact layout like
  Verify your email; ✕ and Done go back to the console.
-->
<#assign back = (pageRedirectUri?has_content)?then(pageRedirectUri, (client.baseUrl)!'')>
<@layout.registrationLayout layout="compact" displayMessage=false; section>
  <#if section = "header">
    <#if messageHeader??>${kcSanitize(msg("${messageHeader}"))?no_esc}<#else>${message.summary}</#if>
  <#elseif section = "close">
    <#if back?has_content>
      <a class="zp-close" href="${back}" aria-label="${msg("zpClose")}"><svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></a>
    </#if>
  <#elseif section = "form">
    <p class="zp-sentence">${message.summary}<#if requiredActions??><#list requiredActions>: <strong><#items as action>${kcSanitize(msg("requiredAction.${action}"))?no_esc}<#sep>, </#items></strong></#list></#if></p>
    <#if !skipLink??>
      <div class="zp-actions zp-actions--row">
        <#if pageRedirectUri?has_content>
          <a class="zp-button zp-button--primary" href="${pageRedirectUri}">${msg("zpDone")}</a>
        <#elseif actionUri?has_content>
          <a class="zp-button zp-button--primary" href="${actionUri}">${msg("proceedWithAction")}</a>
        <#elseif (client.baseUrl)?has_content>
          <a class="zp-button zp-button--primary" href="${client.baseUrl}">${msg("zpDone")}</a>
        </#if>
      </div>
    </#if>
  </#if>
</@layout.registrationLayout>
