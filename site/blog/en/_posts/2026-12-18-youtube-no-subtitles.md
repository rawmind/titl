---
title: "YouTube video has no subtitles? How to get them anyway"
seo_title: "YouTube video has no subtitles: how to get them"
description: "Why some YouTube videos have no captions, what YouTube's own settings can and cannot do, and how to get subtitles and a translation for any video for free."
---

*No CC button, or captions that never appear? Here is why that happens, what to try in YouTube first, and how to get subtitles and a translation for a video that has none.*

## Why a video has no subtitles

YouTube shows subtitles only when they exist for that video. They come from two places: the uploader adds them, or YouTube generates them automatically from the speech. A video ends up with none when:

- **The uploader turned captions off.** Automatic captions can be disabled for a video or a whole channel.
- **YouTube does not make automatic captions for that language.** Automatic captions cover only some languages, so many talks, interviews and lessons get nothing.
- **The audio is hard to recognize:** music over speech, several people talking at once, a noisy room or a long silence at the start.
- **The video is new or long.** Automatic captions can take a while to appear after an upload, and some videos never get them.
- **It is a live stream.** Live captions exist only for some streams and languages.

## First, check YouTube's own settings

Before installing anything, make sure the captions are not simply hidden:

1. Press the **CC** button in the player, or the **C** key.
2. Open **Settings (⚙) → Subtitles/CC**. If you see a language there, pick it. "(auto-generated)" means YouTube made them itself.
3. For another language, choose **Auto-translate** in the same menu.

**Auto-translate only works when the video already has subtitles.** If the Subtitles/CC menu is missing or empty, YouTube has nothing to translate, and no player setting will help.

## Get subtitles for any video with Titl

[Titl](https://rawmind.github.io/titl/) is a free, open-source Chrome extension that makes subtitles from the video's audio itself, so it does not need YouTube's captions at all. It uses [Whisper](https://github.com/openai/whisper), OpenAI's open speech recognition model, which understands about 100 languages.

What makes it different:

- **It runs on your own computer.** The audio goes to a small helper app on your machine, never to a cloud service. There is no account and no subscription.
- **Subtitles appear on time.** In lookahead mode Titl plays a muted copy of the video a few seconds ahead in a hidden tab, so each line is ready when it is spoken. For live streams it shows subtitles 3–5 seconds late.
- **It translates as well.** Chrome's built-in on-device translator covers about 36 languages; you can also use a [local AI model](../local-llm-translation/) that reads the previous lines for context. You can show the original and the translation together, or only the translation.
- **It detects the spoken language** automatically, or you pick it from a list.

![Titl showing Serbian subtitles with an English translation on a YouTube video]({{ '/store/screenshot-1-subtitles.png' | relative_url }})

### Setup

1. [Add Titl to Chrome](https://chromewebstore.google.com/detail/titl/bpapgchpopccpbgbkfldmdmfmddgoeme). It also works in Edge and Brave.
2. Install the helper app, which runs Whisper:
   - **macOS:** `brew install rawmind/tap/titl && titl install`
   - **Windows:** in PowerShell, `irm https://github.com/rawmind/titl/releases/latest/download/install.ps1 | iex`, or `winget install rawmind.Titl`
   - **Linux:** download `titl` from the [latest release](https://github.com/rawmind/titl/releases/latest) and run `titl install`

   `titl install` downloads whisper.cpp and a speech model (0.5–1.6 GB) and connects the helper to your browsers.
3. Open the video, click **Titl → Start subtitles**, and pick a translation language if you want one.

A graphics card makes it fast: Apple Silicon Macs, or an NVIDIA card on Windows and Linux. Without one, Titl uses a smaller model on the processor.

## If YouTube's automatic subtitles are wrong

Automatic captions are sometimes there but useless: wrong words, no punctuation, or the wrong language. Titl helps here too. Turn YouTube's captions off with **CC** and start Titl instead. Whisper is often more accurate, especially for languages where YouTube's recognition is weak, and you can fix the spoken language in Titl's settings if it guesses wrong.

## Questions

**Is it free?** Yes. Titl is open source under the MIT license.

**Does it send my audio anywhere?** No. The audio stays on your computer; Titl only talks to the helper on `127.0.0.1`. See the [privacy policy](https://github.com/rawmind/titl/blob/master/PRIVACY.md).

**Does it work on other sites?** Titl is made for YouTube. Live mode can make subtitles for the audio of other tabs, but they appear a few seconds late.
