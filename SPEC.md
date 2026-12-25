# Card Book: Software Requirements Specification

Card Book ("Raccoglitore carte") is a personal, single-file web app that catalogues Italian Pokémon cards from the camera, photos or video.

## 1. Conventions

### 1.1 Requirement levels

| Level | Prefix | Answers | Written in terms of |
|---|---|---|---|
| User requirement | UR | What does the user need, and why? | The user's goal, with no reference to the solution |
| System requirement | SR | What must the app do, seen from outside? | Observable behaviour of the whole app |
| Subsystem requirement | SSR | What must each module do to achieve it? | One module, with a measurable criterion where possible |

- Every SR has one or more parent URs, and every SSR has one or more parent SRs.
- "Shall" marks a binding requirement.
- Identifiers are permanent. They are never renumbered or reused, so gaps and grouping by hundreds are normal.

### 1.2 Subsystems

| Range | Subsystem | Source |
|---|---|---|
| SSR-1xx | Imaging: card detection, rectification, focus, photo formats | `src/vision.ts`, `src/photo.ts` |
| SSR-15x | Capture: camera, still shots, video files | `src/index.ts` |
| SSR-17x | Compute: CPU/GPU selection, benchmark | `src/engine.ts`, `src/gpu.ts`, `src/bench.ts` |
| SSR-2xx | Recognition: text reading and catalogue matching | `src/ocr.ts`, `src/catalog.ts` |
| SSR-3xx | Local storage: database, backup, export | `src/store.ts` |
| SSR-4xx | Synchronisation: account, merge, server rules | `src/cloud.ts`, `supabase/schema.sql` |
| SSR-5xx | User interface | `src/index.ts`, `src/index.html` |
| SSR-6xx | Packaging and catalogue data | `scripts/`, `embeddings/` |

### 1.3 Verification methods

| Code | Method | Evidence |
|---|---|---|
| T | Automated unit or integration test | A test in `src/tests/` whose title starts with the SSR identifier. A failing test blocks the build. |
| D | Demonstration in a browser | Performed during development with simulated cameras and a simulated server. The scripts are not in this repository, so it must be repeated by hand after relevant changes. |
| I | Inspection of code or build output | Review |

## 2. User requirements

| ID | Requirement |
|---|---|
| UR-001 | The user shall be able to catalogue physical Italian Pokémon cards by showing them to the camera or by supplying photos or a video, without typing their data. |
| UR-002 | The user shall be able to trust the identification of each card and correct it when it is wrong. |
| UR-003 | The user shall keep the collection between sessions and be able to take the data elsewhere. |
| UR-004 | The user shall be able to browse the collection and see which cards are missing from each expansion. |
| UR-005 | The user shall be able to run the app without installing anything. |
| UR-006 | The user shall find the same collection on every device they sign in to, with other users unable to see it. |
| UR-007 | The user shall be able to scan many cards in sequence without waiting for each one. |

## 3. System requirements

### 3.1 Acquisition

| ID | Parent | Requirement |
|---|---|---|
| SR-010 | UR-001 | The app shall locate and straighten one or more cards in an image, whatever their rotation. |
| SR-013 | UR-001 | When using the camera, the app shall take full-resolution still photos where the browser allows it, and shall otherwise use the video frame. |
| SR-014 | UR-001, UR-007 | The app shall take the photo by itself when the card is still and in focus, and shall signal a capture only when the card has entered the queue. |
| SR-016 | UR-001 | The app shall accept photo files, including HEIC, and extract each distinct card from a video file. |

### 3.2 Identification

| ID | Parent | Requirement |
|---|---|---|
| SR-020 | UR-001, UR-002 | The app shall identify a card on the device, without a network connection, by comparing its printed text with a built-in catalogue. |
| SR-021 | UR-002 | The app shall add a card without confirmation only when the printed evidence identifies exactly one catalogue card. |
| SR-022 | UR-002 | The app shall propose only cards supported by agreeing evidence, and shall otherwise report the card as not recognised. |
| SR-026 | UR-001, UR-002 | When the text is not sufficient, the app shall compare the artwork with an index of card images on the device, and use the result only as supporting evidence. |
| SR-027 | UR-001, UR-007 | The app shall identify a card from its printed collector code alone, without needing to see the rest of the card. |
| SR-025 | UR-002 | The user shall be able to confirm, change, undo or manually search the identification of any scanned card. |

### 3.3 Throughput and diagnostics

| ID | Parent | Requirement |
|---|---|---|
| SR-011 | UR-007 | The app shall use the graphics processor for an image operation only where it is measurably faster on that device and gives an equivalent result. |
| SR-012 | UR-007 | The app shall include a benchmark whose results the user can copy. |
| SR-015 | UR-002, UR-007 | The app shall show its version and, for each scanned card, the image resolution, focus and processing times. |
| SR-023 | UR-007 | The user shall be able to discard cards that are waiting or being read, individually or together, and undo it. |
| SR-024 | UR-007 | The app shall read the title and the collector code first, in either orientation, and read more of the image only when these are not sufficient. |

### 3.4 Collection and data

| ID | Parent | Requirement |
|---|---|---|
| SR-030 | UR-003 | The app shall store the collection in the browser and warn the user when storage is not available. |
| SR-031 | UR-003 | The user shall be able to save a full backup, restore it, undo the restore, and export the collection as a spreadsheet file. |
| SR-032 | UR-004 | The user shall be able to filter, search and sort the collection, with the HP value visible on each Pokémon card. |
| SR-033 | UR-004 | The app shall show, for each expansion, the owned and missing cards. |

### 3.5 Synchronisation

| ID | Parent | Requirement |
|---|---|---|
| SR-050 | UR-003, UR-006 | The app shall save every change locally first and synchronise it when the user is signed in and online. Without an account, all other functions shall remain available. |
| SR-051 | UR-006 | The app shall merge changes made on several devices without losing copies of a card. |
| SR-052 | UR-006 | The app shall keep each user's data separate, both on the server and in a shared browser. |

### 3.6 Packaging

| ID | Parent | Requirement |
|---|---|---|
| SR-040 | UR-005 | The app shall be delivered as one HTML file containing the code, catalogue, text-reading engine and language data. Artwork recognition may use additional files, without which all other functions shall remain available. |

## 4. Subsystem requirements

### 4.1 Imaging

| ID | Parent | Requirement | Ver. |
|---|---|---|---|
| SSR-101 | SR-010 | The detector shall find a tilted card with a corner error below 4 px in the reference scene. | T |
| SSR-102 | SR-010 | The detector shall separate adjacent cards that have a visible gap between them. | T |
| SSR-103 | SR-010 | The detector shall return no card for an empty background. | T |
| SSR-104 | SR-010 | The homography shall map the corners of the card rectangle onto the detected corners. | T |
| SSR-105 | SR-010 | Contour simplification shall reduce a rounded outline to four sides. | T |
| SSR-106 | SR-014, SR-016 | The card fingerprint shall be stable for the same image and differ between different images. | T |
| SSR-107 | SR-010 | Rotating by 180° twice shall return the original image, and rectification shall produce the requested size. | T |
| SSR-108 | SR-016 | The photo loader shall determine the format from the file content, not from its name or extension. | T |
| SSR-109 | SR-010 | The fast moving average shall equal the direct calculation, including at the image edges. | T |
| SSR-110 | SR-010 | Region labelling shall merge U-shaped regions and keep regions that touch only diagonally separate. | T |
| SSR-111 | SR-010 | On a background close in colour to the card border, the detector shall return the outer edge of the card and not the artwork frame. | T |
| SSR-112 | SR-020 | The label crop shall remove frames and fragments that touch its margin while keeping the characters. | T |
| SSR-113 | SR-014 | The focus measure shall fall with defocus and with motion blur in either direction, and shall not depend on brightness. | T |

### 4.2 Capture

| ID | Parent | Requirement | Ver. |
|---|---|---|---|
| SSR-150 | SR-013 | The camera module shall request the largest still size reported by the device, with the flash off where this can be set. | D |
| SSR-151 | SR-013 | If a still photo fails or takes longer than 5 s, the camera module shall use the video frame. After two consecutive failures it shall stop requesting stills until the camera is reopened. | D |
| SSR-152 | SR-014 | Automatic capture shall start only after the card has been still for 350 ms with focus at or above 0.74, or after 2 s with focus at or above 0.50. | D |
| SSR-153 | SR-014 | A first automatic shot with focus below 0.60 shall be retried once. The sharper of the two shall then be kept. | D |
| SSR-154 | SR-014 | The same card shall be captured again only after it has been out of view for at least 1.5 s. | D |
| SSR-155 | SR-014 | The flash and vibration shall occur only when a card enters the queue, and the reading outcome shall be shown over the camera view. | D |
| SSR-159 | SR-013 | On a device with several rear cameras, the camera module shall open the main one with continuous autofocus where the browser reports it, let the user change it, and remember the choice. | D |
| SSR-160 | SR-013, SR-014 | Where the browser allows it, the user shall be able to focus by touching the image and to set the focus distance. The zoom shall stay at 1×. Zoom and focus shall be requested together, so that neither cancels the other. | D |
| SSR-162 | SR-013 | The camera shall close when its preview has scrolled out of view. A photo being taken shall be completed and kept first. | D |
| SSR-161 | SR-013 | The scan view shall offer the phone's own camera application, and process its photo in the selected mode. | D |
| SSR-158 | SR-014, SR-027 | In code mode the camera shall read the framed area continuously, and add a card only when at least two frames contribute to the result. The same card shall count again only after it has been out of view for at least 1.5 s. | D |
| SSR-156 | SR-016 | The video module shall group consecutive frames of the same card and queue the sharpest frame of each group. | D |
| SSR-157 | SR-016 | The photo loader shall decode HEIC with the bundled decoder when the browser cannot open the file. | D |

### 4.3 Compute

| ID | Parent | Requirement | Ver. |
|---|---|---|---|
| SSR-170 | SR-011 | The engine shall time each operation on both processors and select the GPU only when it takes less than 90% of the CPU time and the outputs match within the set tolerance. | D |
| SSR-171 | SR-011 | A GPU error shall return that operation to the CPU without losing the image, and the user shall be able to switch the GPU off. | D |
| SSR-172 | SR-012 | The benchmark shall use a generated reference card that is identical on every device and report the CPU and GPU time of each step. | D |

### 4.4 Recognition

| ID | Parent | Requirement | Ver. |
|---|---|---|---|
| SSR-201 | SR-020 | The number parser shall extract collector numbers despite common character confusions. | T |
| SSR-202 | SR-020 | Name similarity shall tolerate single reading errors and reject unrelated names. | T |
| SSR-203 | SR-020, SR-021 | A matching number, set total and name shall identify the card with certainty. | T |
| SSR-204 | SR-020 | Expansions with the same total shall be distinguished by card name. | T |
| SSR-205 | SR-020 | When the slash is misread, the number shall be recovered from known set totals. | T |
| SSR-206 | SR-021 | A name alone shall never give certainty. | T |
| SSR-207 | SR-021 | A number and a name that disagree shall never give certainty. | T |
| SSR-208 | SR-021 | Meaningless text shall never give certainty. | T |
| SSR-209 | SR-021 | In a sample of 646 Italian cards, correct readings shall give no wrong certainty, and more than 90% shall be certain. | T |
| SSR-210 | SR-025 | Manual search shall accept a name, number and expansion in any combination. | T |
| SSR-211 | SR-020 | A card shall be identified from the text of the whole photo despite unrelated text. | T |
| SSR-212 | SR-021 | An expansion code with a matching number and total shall give certainty without a name. A number and total alone shall not. | T |
| SSR-213 | SR-021 | One-letter names and copyright years shall not create certainty. | T |
| SSR-214 | SR-022 | Unreadable text containing random valid numbers shall produce at most 3 proposals in 300 trials. | T |
| SSR-215 | SR-022 | When only the name is clear, the matcher shall return printings of that name with none preselected. | T |
| SSR-216 | SR-022 | Alternatives to a proposal shall share its evidence and not be unrelated cards. | T |
| SSR-217 | SR-020, SR-021 | For cards printed without a set total, the expansion code and number shall be sufficient. The number alone shall not. | T |
| SSR-218 | SR-022 | A short name without other evidence shall not be proposed. | T |
| SSR-219 | SR-022 | A word equal to an expansion code shall count only when it immediately precedes the number. | T |
| SSR-220 | SR-024 | The title check shall accept an upright title with minor errors and reject an upside-down one. | T |
| SSR-221 | SR-021 | A lost name suffix (such as ex, V or GX) shall never produce a wrong certainty for any suffixed card with a numeric collector number in the catalogue. | T |
| SSR-222 | SR-024 | The reader shall read the title and code upright, and examine the same two areas upside down only if they are not convincing. | D |
| SSR-223 | SR-024 | The reader shall read the whole photo only when the card edge was not found or the card areas gave no match. | D |
| SSR-224 | SR-021 | A number without a set total shall be accepted only when at least three of four readings with different crops agree. | D |
| SSR-226 | SR-026 | The image preparation shall crop the artwork area and resize it with the same anti-aliased filter used to build the index. | T |
| SSR-227 | SR-026 | The index search shall return the nearest cards in descending order of cosine similarity. | T |
| SSR-228 | SR-021, SR-026 | Artwork alone shall never give certainty. Certainty shall also require the printed number with either its set total or the name. | T |
| SSR-229 | SR-022, SR-026 | Artwork shall support a proposal only when the name read agrees with it, or when similarity is at least 0.70 with a lead of at least 0.20 over any other name. | T |
| SSR-230 | SR-022, SR-026 | Energy cards shall not be proposed from artwork without the collector number. | T |
| SSR-231 | SR-021, SR-026 | A clear artwork match with a different name shall downgrade a text certainty to a proposal, if the image of the card read is in the index. | T |
| SSR-232 | SR-024, SR-026 | The artwork shall be compared only when the title and code are not sufficient. A clear match shall skip the slower readings. | D |
| SSR-233 | SR-027 | The line finder shall locate a row of equally tall characters, tilted up to 9°, dark on light or light on dark, without using the text-reading engine. | T |
| SSR-234 | SR-021, SR-027 | From the code alone, certainty shall require at least three agreeing readings of the number when the expansion code is read, or four when it is not, and exactly one matching card. | T |
| SSR-235 | SR-022, SR-027 | From the code alone, the matcher shall propose nothing when fewer than two readings agree or two numbers tie, and shall ask the user to choose when several expansions match. | T |
| SSR-236 | SR-027 | For cards printed without a set total, the number shall count only next to a known expansion code. | T |
| SSR-237 | SR-024, SR-027 | When the card edge is not found in a photo, the reader shall look for the printed code before any other reading. | D |
| SSR-225 | SR-023 | Discarding a card shall stop its reading before the next step and leave the reading engine usable. | D |

### 4.5 Local storage

| ID | Parent | Requirement | Ver. |
|---|---|---|---|
| SSR-301 | SR-030 | The database shall store, update, delete and replace entries, and keep them after being reopened. | T |
| SSR-302 | SR-030 | If the browser database is unavailable, an in-memory store with the same interface shall be used and report that it is not durable. | T |
| SSR-303 | SR-030 | Adding a card already present in the same variant and condition shall increase its quantity. | T |
| SSR-304 | SR-031 | A restored backup shall equal the saved one. Invalid entries shall be skipped and unrelated files rejected. | T |
| SSR-305 | SR-031 | Exported cells shall be escaped and shall not run as spreadsheet formulas. | T |
| SSR-306 | SR-030, SR-050 | A database from the first app version shall open unchanged, with its entries marked for upload. | T |

### 4.6 Synchronisation

| ID | Parent | Requirement | Ver. |
|---|---|---|---|
| SSR-401 | SR-050 | An entry shall pass from one device to another. The card photo shall stay on the device that took it. | T |
| SSR-402 | SR-051 | Quantity changes made offline on two devices shall be added together. A note edited locally and not yet sent shall take precedence over the server's note. | T |
| SSR-403 | SR-051 | The same new card added on two devices shall count as two copies. | T |
| SSR-404 | SR-051 | A removed card shall disappear from all devices and be possible to add again. | T |
| SSR-405 | SR-051 | Losing a server response shall not double the quantity. | T |
| SSR-406 | SR-051 | A change made while an upload is in progress shall not be lost. | T |
| SSR-407 | SR-050 | Collections larger than one page or batch shall synchronise completely. | T |
| SSR-408 | SR-052 | The server shall prevent a user from reading, writing or deleting another user's entries, and refuse unauthenticated access. | T |
| SSR-409 | SR-052 | The server shall reject values outside the permitted limits. | T |
| SSR-410 | SR-050, SR-052 | The configuration reader shall accept an empty or valid configuration and refuse secret keys. | T |
| SSR-411 | SR-052 | Each account shall have its own database in the browser. | D |
| SSR-412 | SR-051 | On first sign-in, cards added without an account shall move to it. If the account already contains cards, the user shall decide whether to add them. | D |

### 4.7 User interface

| ID | Parent | Requirement | Ver. |
|---|---|---|---|
| SSR-501 | SR-025 | Each scanned card shall offer the proposed card, its alternatives, manual search, and the variant, condition and quantity before it is added. | D |
| SSR-508 | SR-025, SR-027 | Adding by hand and the choice between whole card and code shall be visible at the top of the scan view without scrolling. | D |
| SSR-502 | SR-025 | A card added automatically shall offer a correction that removes the added copy. | D |
| SSR-503 | SR-023 | Each waiting or in-progress card shall have a discard button. A single button shall discard them all, and a temporary undo shall restore them in place. | D |
| SSR-504 | SR-032 | The collection view shall filter by expansion, type and rarity, and sort by HP, date added, expansion, name or number of copies. The initial order shall be HP, highest first; date order shall show the latest first. | D |
| SSR-505 | SR-033 | The expansion view shall show the number of owned cards, show missing cards greyed out, and offer a filter for missing cards only. | D |
| SSR-506 | SR-015 | The header shall show the version. Each scanned card shall show its source, resolution, card width in pixels, focus, preparation time and reading time. | D |
| SSR-509 | SR-050 | While sign-in is switched off in the build, the interface shall not offer it, except to a user who is already signed in or whose session has expired. | D |
| SSR-510 | SR-032 | At each start, the header shall show at the top left one random card of the collection, different from the previous one when more than one is owned. Touching it shall open its details. | D |
| SSR-507 | SR-030 | The data view shall state where the collection is stored and warn when it will be lost on closing. | D |

### 4.8 Packaging and catalogue data

| ID | Parent | Requirement | Ver. |
|---|---|---|---|
| SSR-601 | SR-040 | The build shall produce one HTML file that performs identification when opened over HTTP or directly from disk. | D |
| SSR-602 | SR-040 | Large blocks shall be stored as non-executable text and unpacked after the page has loaded. | I |
| SSR-603 | SR-040 | The build shall stop if the text-reading worker no longer matches the correction applied to it. | I |
| SSR-604 | SR-020 | The catalogue extractor shall read the source data without executing it, prefer Italian names, and use English names where Italian ones are missing. | I |
| SSR-607 | SR-040, SR-026 | The artwork files shall be downloaded at the first scan or on request, never automatically when data saving is on, kept on the device by version, and be possible to switch off. | D |
| SSR-606 | SR-020 | The visual index builder shall produce one image vector per catalogue card with an available image, report the cards without one, and measure retrieval on simulated photos. It shall not publish the images. | I |
| SSR-605 | SR-015 | The version number shall increase with every published build. | I |

## 5. Traceability

Sections 3 and 4 hold the links: each requirement names its parents, and a T in the last column means that a test with the same identifier exists. `src/tests/spec.test.ts` checks the following on every build:

- identifiers are unique, and every parent exists at the level above;
- every UR has an SR, and every SR has an SSR;
- every SSR marked T has a test, and every test has an SSR marked T;
- every risk refers to existing requirements.

## 6. Risks and mitigations

| ID | Related | Risk | Mitigation | Residual risk |
|---|---|---|---|---|
| RISK-01 | SR-021 | A card is added under the wrong identity. | Certainty requires agreeing evidence and no rival (SSR-203 to SSR-221). The user can correct it (SSR-502). | Tuned on few real cards. Holographic, full-art and older cards are not yet verified. |
| RISK-02 | SR-020 | Glare, blur or full-art designs make the text unreadable. | Several crops and contrast corrections, whole-photo reading, manual search, optional request to Claude in the claude.ai version. | The card is reported as not recognised. |
| RISK-03 | SR-010 | Cards that touch are detected as one. | The interface asks for a gap between cards. | Known limitation. |
| RISK-04 | SR-014 | A brief loss of tracking counts the same card twice. | Minimum absence before recounting (SSR-154). | A real duplicate shown too soon is not counted. |
| RISK-05 | SR-014 | Automatic capture yields blurred photos or never captures. | Same focus scale before and after the shot, one retry, then the sharper shot is kept (SSR-152, SSR-153). | Thresholds were tuned on artificially blurred photos. |
| RISK-06 | SR-013 | The still photo is slow, fails, or is less sharp than the video. | Time limit and sharpness comparison (SSR-151, SSR-153). | Depends on the browser and phone. |
| RISK-07 | SR-021 | A number printed without a total is misread and cannot be cross-checked. | Agreement between readings (SSR-224). | More cards need confirmation. |
| RISK-08 | SR-011 | A faulty graphics driver gives wrong results or stops responding. | Comparison with the CPU, automatic fallback, user switch (SSR-170, SSR-171). | Low. |
| RISK-09 | SR-016 | The browser cannot open the photo, for example HEIC named .jpg. | Format taken from content, bundled decoder (SSR-108, SSR-157). | Other formats are refused with a message. |
| RISK-10 | SR-030 | The browser deletes the stored data. | Persistent storage request, backup, synchronisation, warning (SSR-302, SSR-507). | Data without a backup or account can be lost. |
| RISK-11 | SR-052 | A secret server key is placed in the public page. | Refused by both the build and the app (SSR-410). The public key alone reads nothing (SSR-408). | Low. |
| RISK-12 | SR-051 | Cards are counted twice on first sign-in. | The user is asked before cards are added together (SSR-412). | Depends on the user's answer. |
| RISK-13 | SR-051 | A response is lost and another device changes the same card before the retry. | None in this version. | Rare. The change may count twice and must be corrected by hand. |
| RISK-14 | SR-050 | The free server project is paused for inactivity. | The app continues locally and synchronises when the project is resumed. | Devices differ in the meantime. |
| RISK-15 | SR-040 | Large embedded data blocks the page at start-up. | Deferred unpacking (SSR-602) and reading in a worker. | Low. |
| RISK-16 | SR-020 | New expansions are missing from the catalogue. | `make catalog` rebuilds it (SSR-604). | Cards are not recognised until the catalogue is updated. |
| RISK-17 | SR-040 | An update of Tesseract.js breaks the correction applied to its worker. | The build stops (SSR-603). | Low. |
| RISK-19 | SR-026 | The card image is missing from the index (about 1,200 cards) and a similar card is proposed. | Name agreement or very high similarity (SSR-229), confirmation always required (SSR-228). | With the whole name removed from the index, about 1.2% of cards still gave a proposal, mostly the same card under another spelling. |
| RISK-20 | SR-026 | The 27 MB download fails or the device lacks memory. | Text recognition continues unchanged, retry and switch (SSR-607). | Harder photos are recognised less often. |
| RISK-21 | SR-027 | A digit is misread in the same way in every reading, and no name or artwork can contradict it. | Different crops and contrast, agreement between readings and frames (SSR-234, SSR-158). The user can correct it (SSR-502). | No wrong card in 91 degraded test images of 7 cards. |
| RISK-22 | SR-013 | The browser opens a lens without autofocus or does not give control of the focus. | Lens selection, focus controls, phone camera application (SSR-159 to SSR-161). | Continuous scanning may stay blurred at close range on some phones. |
| RISK-18 | SR-020 | The visual index depends on third-party images and their terms. | Images are fetched once at a limited rate, cached privately and never published (SSR-606). | The terms can change. |
