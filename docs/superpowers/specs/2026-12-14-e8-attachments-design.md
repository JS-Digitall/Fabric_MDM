# E8 Attachments on change requests: design

Status: approved under the release owner's standing instruction (decisions taken autonomously, 2026-12-14).

## Intent

A requester backs a change with a document (a quote, a contract, a screenshot) and the approver reads it next to the request (B-17). Old files do not stay forever (B-18).

## Approaches

1. **Files in the SQL database, through Functions** (chosen). The request's own visibility rule (`canSeeRequest`: approve or submit scope where the member is and where it would go) decides who reads a file; retention and backup cover it with the rest of the data.
2. Rayfin storage (`@microsoft/rayfin-storage`). Its folders are owner-scoped: an approver could not read the requester's file without opening the folder to every app user, which breaks row scope. It is also still rolling out and not enabled in every environment.
3. OneLake files via the Lakehouse. Needs a token the Functions do not have for writing, and a second permission model.

## Design

- `mdm.ChangeRequestAttachment` (migration v13), `varbinary(max)`, deleted with its request.
- `addChangeRequestAttachment`, `getChangeRequestAttachment`, `deleteChangeRequestAttachment`; `getChangeRequest` lists `attachments` without content.
- Limits: 2 MB per file (Fabric caps a call at 4 MB and base64 adds a third), 5 files per request. Any content type; the UI always downloads, never renders, a file.
- Attach while pending, by anyone who sees the request; remove only by the uploader, while pending.
- Retention category `attachments`: files of requests closed before the cutoff. Deleting a request deletes its files.

## Rulings

- No virus scanning: files are only ever downloaded, never opened by the app. Cost if wrong: a malicious file reaches an approver's machine like any email attachment.
- Attaching sends no notification and writes no history. Cost: an approver may miss a file added after they looked.
- Files are not in the configuration export or the publication. Cost: none expected; they belong to the request.
