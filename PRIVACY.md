# Privacy policy for Titl

_Last updated: 2026-12-17_

Titl creates subtitles for YouTube videos on your own computer. It is built so that your data never leaves your device.

## What Titl processes

- **Audio of the YouTube video you choose to subtitle.** It is captured only after you press **Start subtitles**, and only from that video. Titl sends it to a speech-recognition server (whisper.cpp) running **on your own computer**, at `127.0.0.1` or `localhost`. The extension refuses any other address. Audio is processed in memory and is not stored.
- **Subtitle text.** It is kept in memory in your YouTube tab while subtitles are shown, and discarded when you stop or close the tab.
- **Translation.** If you turn translation on, subtitle text is translated either by Chrome's built-in on-device translator or, if you choose **Local LLM**, by a language model server running **on your own computer** at `127.0.0.1` or `localhost`. The extension refuses any other address. The text is not sent to any translation service.
- **Settings.** Your choices on the Options page (server address, language, display preferences) are stored in your browser's local extension storage.
- **Rating prompt.** To decide when to ask for a rating, Titl counts subtitle sessions longer than two minutes and remembers the last two dates you used it. This count stays in your browser's local extension storage and is never sent anywhere. The **Rate Titl** button opens the Chrome Web Store with a fixed tag (`utm_source=titl`, `utm_medium=rating_prompt`) so the store's own statistics can tell visits from this button apart; the tag contains nothing about you.
- **Problem reports.** Only when you click **Report on GitHub**, Titl opens a public GitHub issue form with its debug info filled in: version, browser, system, settings, helper and session status and recent errors. The debug info is part of the form's address, so GitHub receives it when the form opens; it is published only if you submit the issue. Helper files are listed by file name only, without their folders, and video IDs are left out; error messages can still contain file paths, so check the form before submitting. GitHub's [privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement) applies to what you post there. You can email the same info instead.
- **Uninstall question.** When you remove Titl, Chrome opens a page on the project website asking why. The page's address contains your browser's language; after a `#`, which browsers do not send to the website, it also contains Titl's version, your operating system and technical details that Titl keeps on your computer only for this page: whether it reached the helper, how many times subtitles were started and how many sessions showed subtitles (counted separately from the rating prompt's count, which is still never sent), the types of its most recent errors when starting, during subtitles and in translation, as fixed short codes (such as `helper-missing`), whisper-server's numeric exit code, whether transcription ran on the GPU or CPU, the last mode used, your browser's name and major version, and the Titl version these details were first recorded with. They also contain counts of how well subtitles kept up: how often each of Titl's internal checks noticed a problem (by fixed name, such as `stuck-wait`), how many times the video waited for subtitles and how many of those waits took over 10 or over 30 seconds, how many times you pressed play or stopped Titl during such a wait, the percentage of playing time that had subtitles ready, how fast transcription runs compared to the length of the audio, the whole minutes Titl has run in total and in its last session, and how many translations failed. And they contain coarse details of your computer: the processor type (such as `arm64`) and number of threads, the total memory in whole gigabytes (or the browser's rounded figure), whether transcription runs on the CPU or which GPU system it uses (such as `metal` or `cuda`), the GPU maker only (such as `apple` or `nvidia`, never the model), the GPU's memory in whole gigabytes, the short name of the Whisper model (such as `small`) and your operating system's major version. They contain no web addresses, video titles, subtitle text, file paths, device or model names of your hardware, or error messages, and the page shows them before you send. Only if you press **Send**, your chosen reason, any comment, Titl's version, your operating system, these technical details and your browser's language are sent to Google Forms; Google's [privacy policy](https://policies.google.com/privacy) applies. Only the developer can see the answers, and they are used only to improve Titl. They aren't linked to your name or email, so please leave personal details out of the comment. Closing the page sends no answer.

## What Titl does not do

- It does not send audio, subtitles or browsing history to the developer or any third party. It sends nothing else either, unless you choose to send a problem report or answer the uninstall question.
- It has no analytics, no tracking, no advertising and no user accounts.
- It does not read or change any website other than YouTube, and on YouTube only the video player.

## The local helper

The optional companion program `titl` runs on your computer. It starts the local whisper.cpp server when the extension asks for it. It uses the network only to download files it needs, with no personal data attached:

- When you run its `install` command, it may download Whisper model files and a small speech-detection model from Hugging Face (`huggingface.co`) and, on Windows and Linux, a prebuilt whisper.cpp from GitHub (`github.com`).
- On Windows, at most once a day when you open Titl's popup, it asks GitHub (`api.github.com`) for Titl's latest public release. If you click **Update**, it downloads the new helper from `github.com`.

As with any download, these sites see your IP address and which file is requested. The helper sends nothing else over the network.

## YouTube

Titl works on YouTube pages that you open. In its default "lookahead" mode, it opens a second, muted copy of the same video in a collapsed tab, so subtitles can be prepared before the speech. That tab is an ordinary YouTube page, subject to YouTube's own [terms](https://www.youtube.com/t/terms) and Google's [privacy policy](https://policies.google.com/privacy). Titl does not collect anything from it beyond the audio described above.

## Website

This policy covers the Titl extension and helper. The project website, https://rawmind.github.io/titl/, uses Google Analytics to count visits, clicks on its download and store links, and copies of its install commands, only after you click **Allow** in its banner; until then nothing is loaded from Google. You can change your choice under **Cookie settings** at the bottom of the site. Google Analytics is subject to Google's [privacy policy](https://policies.google.com/privacy).

## Contact

Questions or concerns: email [titl@devs.team](mailto:titl@devs.team) or open an issue at https://github.com/rawmind/titl/issues.
