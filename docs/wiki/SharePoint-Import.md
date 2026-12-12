# Import from SharePoint

Administrators can pull files from a SharePoint document library into the knowledge base as draft articles. The help desk only reads SharePoint. Nothing there is changed.

## One-time setup (a Microsoft 365 administrator)

![SharePoint setup dialog](images/sharepoint-setup.png)
1. Open the Microsoft Entra admin center, App registrations, New registration. Name it Help Desk SharePoint. Leave the redirect address empty.
2. Open API permissions, Add a permission, Microsoft Graph, Application permissions. Add Sites.Read.All. To limit access to one site, use Sites.Selected instead and grant that site to the app.
3. Choose Grant admin consent.
4. Open Certificates and secrets, New client secret. Copy the Value immediately.
5. From the Overview page copy the Directory (tenant) ID and the Application (client) ID.
6. In the help desk, open Knowledge base, Import from SharePoint, paste the three values and choose Save and test sign-in. The secret is stored encrypted and never shown again.

The values can instead be set with the environment variables SHAREPOINT_TENANT_ID, SHAREPOINT_CLIENT_ID and SHAREPOINT_CLIENT_SECRET.

## Import files
1. Paste the site address, for example https://contoso.sharepoint.com/sites/IT, and choose Open site.
2. Choose a library, open folders, and tick the files. Up to 25 files at a time.
3. Choose Import. Each file is reported as created, updated, unchanged or failed.
4. Review the new drafts in the knowledge base and set their visibility.

## Keeping them current
Imported articles show a link back to the SharePoint file and a Re-import button. A changed file updates the article body only. Title, keywords and visibility stay as you set them, and the earlier text stays in the article History.

## Limits
- Word (.docx), text, Markdown and HTML files only.
- Files are converted to plain text. Images, tables and formatting are not kept.
- Files over 10 MB or 20,000 characters of text are refused.
- There is no automatic sync; re-import is manual.
- Tested against a stand-in for Microsoft Graph, not a real tenant. Try one file first.
