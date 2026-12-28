# Tess Voice comes to the front after dictation on macOS

Reported December 27, 2026. The original code failed the [focus regression check](../tests/mac-dictation-focus.test.ts). Live dictation in another app still needs a manual check.

Leave the main window open behind another app, focus an ordinary text field
in that app, then dictate with Left Option and release. The user reports that
Tess Voice comes back to the front after dictation. It is still unclear whether
the text was inserted on the affected takes.

The editor should keep focus after successful insertion. If a take needs
review, preserve the transcript and make review available without interrupting
typing. Opening Tess Voice explicitly should still bring its window forward.

## Change

The recorder now shows review messages in its nonactivating panel. A notice
expires after six seconds and is cleared before a new take. Its Copy button
uses the finished transcript from that take. A successful insertion stays
quiet. Reporting a background error no longer brings the app to the front.

## Original behavior

In [Recording.swift](../src/mac/app/Recording.swift#L324), completion updated
the transcript and history. A warning called `report`, and a result without
insertion or a warning called `show`. Successful insertion called `inform`.
In [App.swift](../src/mac/app/App.swift#L561), `report` called `show` when
there is no sheet. `show` brings the main window forward and activates the app.
These paths explain a focus change on review. They do not establish its cause
after a successful paste.

## Verification

Use a disposable editor and synthetic text. Compare successful insertion,
auto-paste off and a moved caret with the main window open behind the editor,
then repeat with it closed. Check the frontmost app, key window, insertion
count and review availability after each take. Record only the outcome and
window state. Leave editor contents and audio out of the log.
