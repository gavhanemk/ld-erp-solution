# Sample files: preview, what to upload, and our own tech pack — design

Owner, 15 Dec 2026: "user should able to see preview of the file what they uploaded and mention what file they need to upload like techpack … give tech pack creation option also so we can create our own tech pack and use it". Design approved with "please complete this work". No example tech pack was given; the layout below is ours until one is.

## Why
Samplers need to see a buyer's tech pack or photo without downloading it, to know what the sample needs on file, and to have a tech pack even when the buyer sends none — made by our own team from what the sample already records.

## Goals
- **Preview:** clicking a file on a sample opens it inside the ERP — a picture full size, a PDF paged through, anything else offered as Download. Download and "Open in a new tab" stay one click away.
- **Thumbnails:** each picture in the Files list shows a small picture of itself.
- **What to upload:** the Files box always says "Needed: the tech pack. Add photos, patterns or anything else the sample needs."
- **Make tech pack:** a button builds a tech pack PDF from the sample — its details, pictures from its Files, construction notes, colours and sizes, measurement chart, materials and trims, making route — and files it in Files like an upload. Pressed again, it files a fresh one; when the specification has changed since the last one was made, the box says so.

## Non-goals
- No file kinds or categories (owner, 12 Dec 2026: one plain Files box).
- Purchase and other screens keep their file boxes as they are (the preview is switched on for samples only).
- No server or database change.

## Approaches
- **A. Build the PDF in the browser with jsPDF (already a dependency) and file it through the Files box's own upload (picked).** A real PDF in Files, previewable and downloadable like any upload; no server change.
- **B. A tech pack print page ("Save as PDF" from the print box).** Always current, but nothing is filed in Files and it needs a person to save and upload it.
- **C. Make the PDF on the server.** Needs a new PDF library and a route; nothing gained over A.

## Decided (my calls, approved with the design)
- The preview fetches the file's bytes and shows them from the browser, so it works whether storage serves the file inline (live) or as a download (local test copy).
- The tech pack is A4, black and white like every ERP print, named "Tech pack <sample no> R<round> <date>.pdf"; up to four pictures from Files go on it.
- "Remade whenever the specification changes" = the box says when the specification changed after the last tech pack, and Make tech pack files a fresh one; it is not remade on every save.
