---
title: "Improving YouTube subtitle translation with Gemma, running on your own computer"
seo_title: "Translate YouTube subtitles with a local AI model"
description: "Set up Google's Gemma on macOS, Windows or Linux and let Titl translate YouTube subtitles with context. Free, private, nothing leaves your computer."
---

*How to make Titl translate subtitles with a local language model on macOS, Windows and Linux. Free, private, and nothing leaves your computer.*

Titl makes subtitles for YouTube videos, even ones that have none, by running Whisper on your computer. To translate them, it uses Chrome's built-in translator by default. That works out of the box and is very fast, but it translates each line on its own, with no idea what came before or after.

[Whisper](https://github.com/openai/whisper) is an open speech recognition model from OpenAI, trained on 680,000 hours of audio in about 100 languages. Titl runs it through [whisper.cpp](https://github.com/ggml-org/whisper.cpp), a fast C++ version that works on Mac, Windows and Linux, so the sound of the video never leaves your computer.

Spoken subtitles are cut into short lines, often in the middle of a sentence. A line-by-line translator sees "in order to find a tool" with no subject and guesses. Whisper also mishears words from time to time, and the translator has no context to recover from that.

A local language model fixes most of this. Titl sends it each line together with the 4 lines before it and their translations. The model can finish split sentences, keep names and terms consistent, and see through a misheard word. It also translates Serbian as Serbian, where Chrome only has Croatian.

This guide sets up **Gemma 3**, Google's open model, on your own computer and connects it to Titl. Setup takes about 10 minutes, most of it waiting for the download.

## What you need

- **Titl** installed, with subtitles already working. If not, start with the [install guide](https://rawmind.github.io/titl/#install).
- **Memory:** 16 GB or more for Gemma 3 12B, the one we recommend. With 8 GB, use TranslateGemma 4B: it's smaller and faster but makes more mistakes.
- **Disk space:** 7.3 GB for Gemma 3 12B, 2.5 GB for TranslateGemma 4B or Gemma 3 4B.

On a Mac with Apple silicon (M1 or later), the model uses the graphics part of the chip automatically. On Windows and Linux, a graphics card makes it much faster; without one, the model runs on the processor, which is fine for 4B but often too slow for 12B.

## Which model to choose

We measured the models on a public benchmark: 3,968 Serbian lines from [WMT24++](https://huggingface.co/datasets/google/wmt24pp) (news, speech, social media and fiction), cut mid-sentence like subtitles and translated into English and Russian on an Apple M4 Max with Titl's own prompt. COMET-22 and chrF++ compare each translation with a human reference; higher is better.

| Model | Download | Memory in use | Median time per line | Into English, COMET-22 / chrF++ | Into Russian, COMET-22 / chrF++ |
|---|---|---|---|---|---|
| Gemma 3 12B | 7.3 GB | ~7.8 GB | 0.9–1.1 s | **0.792 / 54.5** | **0.753 / 42.4** |
| [TranslateGemma](https://huggingface.co/bullerwins/translategemma-4b-it-GGUF) 4B | 2.5 GB | ~2.8 GB | 0.3–0.4 s | 0.762 / 51.8 | 0.713 / 40.0 |
| Gemma 3 4B | 2.5 GB | ~2.8 GB | 0.3–0.4 s | 0.742 / 49.3 | 0.683 / 38.5 |
| Chrome's built-in translator (Serbian sent as Croatian) | one language pack | inside Chrome | under 0.01 s | 0.745 / 50.3 | 0.655 / 39.6 |

Memory is the llama.cpp server after warm-up, with `--cache-ram 0` as in the command below.

Gemma 3 12B is the best in both languages and the only option clearly better than Chrome's translator. It joins sentences split across lines and keeps names right, and at about a second per line it easily keeps up with speech. With 8 GB of memory, TranslateGemma 4B, a Gemma model tuned for translation, is the best small model: it beats Gemma 3 4B in both languages and is a little better than Chrome, though now and then it repeats a phrase from the line before. Gemma 3 4B is about level with Chrome. Chrome's built-in translator, which Titl uses by default, is by far the fastest, but it translates each line on its own and only knows Croatian, so it trips on lines cut mid-sentence: for "ima svoju priču, sine", where "everyone" is on the line before, it wrote "He has his story, son".

## Step 1: Start a model server

Titl talks to any program that offers an OpenAI-compatible API on your computer. Pick one of these three. **llama.cpp** is the fastest and what we measured with; **Ollama** and **LM Studio** are easier if you prefer an app.

### Option A: llama.cpp (recommended)

Install it:

- **macOS:** `brew install llama.cpp`
- **Windows:** `winget install llama.cpp`, or download a build from the [llama.cpp releases](https://github.com/ggml-org/llama.cpp/releases) (pick the CUDA one if you have an NVIDIA card)
- **Linux:** `brew install llama.cpp` with Homebrew on Linux, or download a build from the [llama.cpp releases](https://github.com/ggml-org/llama.cpp/releases)

Then start the server in a terminal:

```sh
llama-server -hf ggml-org/gemma-3-12b-it-GGUF --port 8081 --no-mmproj --swa-full -c 2048 -np 1 --cache-ram 0
```

The first start downloads the model, which takes a while. Leave the terminal open while you watch videos.

For TranslateGemma 4B, which needs a different chat template:

```sh
llama-server -hf bullerwins/translategemma-4b-it-GGUF:Q4_K_M --no-jinja --chat-template gemma --port 8081 --swa-full -c 2048 -np 1 --cache-ram 0
```

For Gemma 3 4B, replace `gemma-3-12b-it-GGUF` with `gemma-3-4b-it-GGUF` in the first command.

Don't skip the flags at the end. `--swa-full -c 2048 -np 1` makes translation about 3× faster: Titl's prompts are short (under 300 tokens), and without `--swa-full` llama.cpp reprocesses the whole prompt for every line. `-c 2048` keeps the cache small enough to fit in memory. `--cache-ram 0` turns off llama.cpp's prompt cache, which otherwise grows to as much as 8 GB of RAM over time.

The **Model API URL** in Titl is `http://127.0.0.1:8081/v1`, which is already the default.

### Option B: Ollama

1. Install [Ollama](https://ollama.com/download) for your system.
2. Download the model: `ollama pull gemma3:12b` (or `gemma3:4b`).
3. Allow Chrome extensions to reach Ollama. Without this, Titl gets "Model API returned 403".

- **macOS:** run `launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"`, then quit and reopen Ollama.
- **Windows:** run `setx OLLAMA_ORIGINS "chrome-extension://*"`, then quit Ollama from the tray and start it again.
- **Linux:** run `sudo systemctl edit ollama`, add these lines, then `sudo systemctl restart ollama`:

```ini
[Service]
Environment="OLLAMA_ORIGINS=chrome-extension://*"
```

In Titl, the **Model API URL** is `http://127.0.0.1:11434/v1` and the **Model name** is `gemma3:12b` (or `gemma3:4b`).

### Option C: LM Studio

1. Install [LM Studio](https://lmstudio.ai/).
2. Search for **gemma-3-12b** (or **gemma-3-4b**) and download it.
3. Open the **Developer** tab, load the model and start the server.

In Titl, the **Model API URL** is `http://127.0.0.1:1234/v1`. Set the **Model name** to the model's name as LM Studio shows it.

## Step 2: Connect Titl

1. Open Titl's **Options**.
2. Under **Translation**, set **Translator** to **Local LLM (better, uses context)**.
3. Check the **Model API URL**, and the **Model name** if you use Ollama or LM Studio.
4. Click **Test connection**. You should see a sample translation.
5. Click **Save**.

Open a YouTube video, turn on Titl and pick a language under **Translate to**. Lines are translated nearest to the playhead first. In lookahead mode, **Pause until ready** waits for the translation too, so you never see untranslated lines. In live mode, the translation appears a moment after the original.

## If something goes wrong

| What you see | What to do |
|---|---|
| "Translation unavailable: Cannot reach the model API" | The server isn't running, or the URL is wrong. Start it again and click **Test connection**. |
| "Model API returned 403" with Ollama | Set `OLLAMA_ORIGINS` as in Option B and restart Ollama. |
| The video keeps pausing for translation | The model is slower than the speech. With llama.cpp, check that the command includes `--swa-full -c 2048 -np 1`. Otherwise switch to TranslateGemma 4B. |
| Translations are odd for one language | Try Gemma 3 12B if you use 4B. Smaller models struggle more with less common languages. |

## Is it private?

Yes. The model runs on your computer, and Titl only accepts a model server on `127.0.0.1` or `localhost`, so subtitles are never sent to the internet. Speech recognition already runs locally with Whisper, so with a local model the whole pipeline, from audio to translated subtitles, stays on your machine.
