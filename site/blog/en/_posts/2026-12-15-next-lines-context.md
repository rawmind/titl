---
title: "Why Titl stopped sending a local LLM the next subtitle lines"
seo_title: "Why a local LLM shouldn't see the next subtitle lines"
description: "On 3,968 subtitle-style Serbian lines, giving a local model the next lines as context made it translate them too early. Removing them improved every model."
---

*Sending a translation model the upcoming lines "for context only" sounds harmless. Let's test it on 3,968 lines and three models: <span class="spoiler" tabindex="0">every one of them translated worse</span>.*

Titl makes subtitles for YouTube with Whisper and can translate them with a local language model. Subtitle lines are fragments of speech, often cut in the middle of a sentence, so Titl sends the model each line together with the 4 lines before it and their translations.

In lookahead mode Titl already knows what will be said next, so it also sent the 2 following lines, marked "Next lines (context only)". The idea was that the model could see how a sentence ends. From version 0.1.34, Titl no longer sends them. This article shows why.

## What went wrong

The model did not treat the next lines as context only. It often translated them into the current line. Then one of two things happened on the following line: it translated the same text again, or it skipped it.

Here is Gemma 3 4B on two consecutive lines of a talk from the data:

| Serbian line | Translation shown |
|---|---|
| da je sve u redu. Napraviću neke greške. Osećam to. Ovo je | it's all in order. I'm going to make some mistakes. I feel it. This is one of those days. I'll wait for people to wake up and then we'll start. |
| jedan od onih dana. Sačekaću da se ljudi popnu pa ćemo početi. | one of those days. I'll wait for people to wake up and then we'll start. |

The viewer reads a sentence before it is spoken, and then reads it again.

Gemma 3 12B did the other thing. For a line that ends "…Regrutovanje žena koje primaju platu na" ("…Recruiting women who receive a salary in"), it wrote "positions of teachers and healthcare workers in their own communities". That is the text of the next two lines. The current line was never translated.

## Measuring

- **Data:** the Serbian side of [WMT24++](https://huggingface.co/datasets/google/wmt24pp) (Apache-2.0): 960 paragraphs in 170 documents from news, speech, social media and fiction, each with a reference: the English original and a human Russian translation.
- **Lines:** every paragraph was cut at word boundaries into lines of at most 84 characters, the way Titl's lines look (a random limit of 20–84 per line; median length 42). That gave 3,968 lines, and 77% of them end mid-sentence.
- **Models:** Gemma 3 12B, Gemma 3 4B and TranslateGemma 4B (all Q4_K_M) in llama.cpp on an Apple M4 Max, called with Titl's own prompt and its temperature of 0.2.
- **Two runs per model:** with the 2 next lines, and without them. Nothing else changed.
- **Quality:** the translated lines within each paragraph are joined, and the resulting text is compared with the reference translation using COMET-22 and chrF++.
- **Running ahead:** a word aligner (based on mBERT) linked each translated word to the Serbian words of the previous, current and next lines. A line counts as running ahead when at least 3 of its words, and at least a quarter of them, belong to later lines. Neighbouring lines that share 4 words in a row, when the Serbian lines do not, are counted separately.
- **Statistics:** 95% intervals and paired tests from 2,000 bootstrap resamples of documents.

The detector is not perfect, so it was checked for errors in both directions. Chrome's built-in translator never sees the next line, and the detector still flags about 3% of its lines; that is the noise floor. When the next line's translation was appended to 545 lines on purpose, the detector caught 82% of them.

## Results

Each cell shows the value "with next lines" → "without them".

**Translation direction: Serbian → English**

| Model | Lines that run ahead | Neighbouring line pairs sharing 4 words | COMET-22 | chrF++ | Median time per line |
|---|---|---|---|---|---|
| Gemma 3 12B | 14.4% → 3.4% | 6.4% → 0.3% | 0.773 → 0.792 | 54.0 → 54.5 | 1.07 s → 0.86 s |
| Gemma 3 4B | 19.6% → 3.5% | 14.2% → 0.4% | 0.717 → 0.742 | 49.1 → 49.3 | 0.38 s → 0.31 s |
| TranslateGemma 4B | 24.9% → 3.8% | 24.7% → 2.9% | 0.720 → 0.762 | 49.6 → 51.8 | 0.42 s → 0.31 s |

**Translation direction: Serbian → Russian**

| Model | Lines that run ahead | Neighbouring line pairs sharing 4 words | COMET-22 | chrF++ | Median time per line |
|---|---|---|---|---|---|
| Gemma 3 12B | 7.5% → 1.6% | 2.2% → 0.1% | 0.723 → 0.753 | 40.7 → 42.4 | 1.25 s → 1.07 s |
| Gemma 3 4B | 16.4% → 1.8% | 9.5% → 0.8% | 0.652 → 0.683 | 37.7 → 38.5 | 0.42 s → 0.36 s |
| TranslateGemma 4B | 17.6% → 2.6% | 13.9% → 2.3% | 0.682 → 0.713 | 39.0 → 40.0 | 0.47 s → 0.35 s |

Without the next lines, running ahead falls to the noise floor for every model in both directions. Quality goes up on both metrics, and every difference is statistically significant except chrF++ for Gemma 3 4B into English. The median time per line also drops by 13–26%, because the prompt is shorter and the model writes less.

The 4B models ran ahead more often than the 12B model (16–25% of lines against 7–14%). TranslateGemma 4B sometimes fell into a loop and repeated one sentence about 30 times until it hit the length limit.

## Why it happens

A likely explanation, not tested separately: the prompt put the current line first and the next lines right after it. For a language model, the most natural continuation of that text is to keep translating. A label that says "context only" is a weak instruction against a strong pattern.

The error also feeds itself. Each translation goes back into the prompt as a previous line. Once a line has run ahead, the model sees that the next text is already translated, and it either repeats it or leaves it out.

## The fix

Titl now builds the context from previous lines only:

```js
function cueContext(cue) {
  const i = cues.indexOf(cue);
  if (i < 0) return {};
  return {
    before: cues.slice(Math.max(0, i - LLM_CONTEXT_BEFORE), i).map((c) => ({ text: c.src ?? c.text, translation: c.translation || '' })),
  };
}
```

The "Next lines" block is gone from the prompt. The rest of the prompt is unchanged, so the "without them" numbers were measured with the prompt Titl ships now.

## What was given up, and what comes next

The next lines did help sometimes. In one talk a line starts "ima svoju priču, sine" and its subject, "everyone", is on the line before. In the Russian run, with the next lines Gemma 3 12B wrote "У каждого своя история, сын" ("Everyone has their own story, son"); without them, "У неё своя история, сын" ("She has her own story, son"). The scores say such wins were smaller than the damage.

They also say there is more to win. When the same models translate whole Serbian paragraphs into English with no cuts, chrF++ rises by 1.8 points for Gemma 3 12B and by 5.5 for Gemma 3 4B. Uncut, Gemma 3 4B scores about the same as Gemma 3 12B does line by line. This is an upper bound, not a forecast: a paragraph holds more upcoming text than Titl's lookahead window. The plan is to send several lines at once and ask for the same number of lines back, so the model sees whole sentences and cannot write the same text twice. Before it ships, it will be measured against the same data.

## Limits of this benchmark

- The Serbian text is a human translation of English originals, not transcribed Serbian speech, and it has no recognition errors.
- The line cuts are simulated, not Whisper's.
- The Russian reference was translated from English, not from Serbian, which is partly why the Russian scores are lower for every model.
- COMET-22 separates systems poorly on this data: the untranslated Serbian text already scores 0.68. So chrF++ and agreement between the two metrics matter more than COMET alone, and the chrF++ gain into English is small for the two Gemma 3 models.
- The detector's 82% was measured on synthetic run-ahead (a whole next-line translation appended), and its noise floor on Chrome's output. Real partial run-ahead may be caught less often.
- Only one way of sending the next lines was tested: as a labelled list right after the current line. Another layout might work better.
- TranslateGemma 4B ran from a community GGUF with the generic Gemma chat template (`--no-jinja --chat-template gemma`), not its own translation template.
- One model family, one quantisation (Q4_K_M) and one source language; quality was scored automatically per paragraph, with no human judgement.
- Timings were taken on a machine that was partly in use, so treat them as approximate.
- Each combination of model and mode was run once. Rerunning with the same `--seed` gives the same translation (checked on one configuration), but the spread between different `--seed` values was not measured.
