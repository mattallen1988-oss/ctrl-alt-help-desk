# Documents and version history

Documents are records with fields you define, such as network configurations, vendor records, servers and procedures. Open Service desk, Documents.

## Write a document

![Documents list](images/documents-list.png)
1. Choose New document and pick a type.
2. Fill in the fields. Only the title and fields marked required must be filled.
3. Optionally pick the technical service it belongs to. The document then appears under that service on the Technical services page.
4. Choose Save.

Do not store passwords or secrets in documents. Use a password manager.

![Writing a network configuration](images/document-editor.png)

## Define your own types (administrators)
1. Choose Document types, then New type.
2. Give it a name and add fields. Field kinds: short text, long text, date, number, pick one (one choice per line), yes or no, and web link.
3. Use the arrows to reorder fields. Renaming a field keeps what was already entered. A type that has documents cannot be deleted.

Four starter types are created once: Network configuration, Vendor record, Server and Procedure. Edit or delete them freely.

![Editing a document type](images/document-types.png)

## Version history
Every change to a document keeps the earlier version. Open a document and choose History to see the list, a line by line comparison with the current version, and a Restore button. Restoring first saves the current version, so a restore can itself be undone. Up to 50 versions are kept per document.

![Earlier versions of a document](images/document-history.png)

## Knowledge base history
Administrators see a History button on each knowledge base article with the same list, comparison and restore. History starts from the first edit after this feature was installed; earlier edits were not recorded. Restoring marks the article as reviewed and is written to the audit log.

![Knowledge base article history](images/kb-history.png)

Limits: documents are for staff only, are not shown on the public portal, and are not searched by ticket suggestions.
