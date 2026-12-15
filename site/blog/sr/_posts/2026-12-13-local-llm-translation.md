---
title: "Poboljšavamo prevod YouTube titlova uz Gemma, na vašem računaru"
seo_title: "Prevod YouTube titlova lokalnim AI modelom"
description: "Podesite Googleov Gemma na macOS-u, Windowsu ili Linuxu i neka Titl prevodi YouTube titlove uz kontekst. Besplatno, privatno, sve ostaje na računaru."
---

*Kako da Titl prevodi titlove lokalnim jezičkim modelom na macOS-u, Windowsu i Linuxu. Besplatno, privatno, i ništa ne napušta vaš računar.*

Titl pravi titlove za YouTube video snimke, čak i za one koji ih nemaju, tako što pokreće Whisper na vašem računaru. Za prevod podrazumevano koristi Chromeov ugrađeni prevodilac. On radi odmah i veoma je brz, ali prevodi svaki red posebno, bez ikakve ideje šta je bilo pre ili posle.

[Whisper](https://github.com/openai/whisper) je otvoreni model za prepoznavanje govora kompanije OpenAI, treniran na 680.000 sati zvuka na oko 100 jezika. Titl ga pokreće preko [whisper.cpp](https://github.com/ggml-org/whisper.cpp), brze C++ verzije koja radi na Macu, Windowsu i Linuxu, pa zvuk videa nikad ne napušta vaš računar.

Govorni titlovi su isečeni na kratke redove, često usred rečenice. Prevodilac koji radi red po red vidi „kako bih pronašao alat“ bez subjekta i nagađa. Whisper ponekad i pogrešno čuje reč, a prevodilac nema kontekst da to ispravi.

Lokalni jezički model rešava većinu ovoga. Titl mu šalje svaki red zajedno sa 4 prethodna reda i njihovim prevodima. Model može da dovrši prekinute rečenice, da imena i pojmove prevodi dosledno i da prepozna pogrešno čutu reč. Uz to prevodi srpski kao srpski, dok Chrome ima samo hrvatski.

Ovaj vodič postavlja **Gemma 3**, Googleov otvoreni model, na vaš računar i povezuje ga sa Titlom. Podešavanje traje oko 10 minuta, uglavnom čekanje na preuzimanje.

## Šta vam treba

- Instaliran **Titl**, sa titlovima koji već rade. Ako nije, počnite od [uputstva za instalaciju](https://rawmind.github.io/titl/sr/#install).
- **Memorija:** 16 GB ili više za Gemma 3 12B, koji preporučujemo. Sa 8 GB koristite TranslateGemma 4B: manji je i brži, ali pravi više grešaka.
- **Prostor na disku:** 7,3 GB za Gemma 3 12B, 2,5 GB za TranslateGemma 4B ili Gemma 3 4B.

Na Macu sa Apple čipom (M1 ili noviji) model automatski koristi grafički deo čipa. Na Windowsu i Linuxu grafička kartica ga znatno ubrzava; bez nje model radi na procesoru, što je dovoljno za 4B, ali je za 12B često presporo.

## Koji model izabrati

Modeli su upoređeni na javnom benchmarku: 3968 srpskih redova iz [WMT24++](https://huggingface.co/datasets/google/wmt24pp) (vesti, govor, društvene mreže, književnost), isečenih usred rečenice kao titlovi i prevedenih na engleski i ruski na Apple M4 Max, sa Titlovim promptom. COMET-22 i chrF++ porede prevod sa referentnim prevodom koji je uradio čovek; više je bolje.

| Model | Preuzimanje | Zauzeta memorija | Medijana vremena po redu | Na engleski, COMET-22 / chrF++ | Na ruski, COMET-22 / chrF++ |
|---|---|---|---|---|---|
| Gemma 3 12B | 7,3 GB | ~7,8 GB | 0,9–1,1 s | **0,792 / 54,5** | **0,753 / 42,4** |
| [TranslateGemma](https://huggingface.co/bullerwins/translategemma-4b-it-GGUF) 4B | 2,5 GB | ~2,8 GB | 0,3–0,4 s | 0,762 / 51,8 | 0,713 / 40,0 |
| Gemma 3 4B | 2,5 GB | ~2,8 GB | 0,3–0,4 s | 0,742 / 49,3 | 0,683 / 38,5 |
| Chromeov ugrađeni prevodilac (srpski poslat kao hrvatski) | jedan jezički paket | unutar Chromea | ispod 0,01 s | 0,745 / 50,3 | 0,655 / 39,6 |

Memorija je llama.cpp server posle zagrevanja, sa `--cache-ram 0` kao u komandi ispod.

Gemma 3 12B je najbolja na oba jezika i jedina jasno nadmašuje Chromeov prevodilac. Spaja rečenice prekinute između redova, ispravno prevodi imena i, sa oko sekundu po redu, lako prati govor. Sa 8 GB memorije najbolji mali model je TranslateGemma 4B, Gemma model prilagođen prevođenju: bolji je od Gemma 3 4B na oba jezika i malo bolji od Chromea, mada ponekad ponovi frazu iz prethodnog reda. Gemma 3 4B je otprilike na nivou Chromea. Chromeov ugrađeni prevodilac, koji Titl podrazumevano koristi, daleko je najbrži, ali prevodi svaki red posebno i zna samo hrvatski, pa se saplete na redovima prekinutim usred rečenice: za „ima svoju priču, sine“, gde je „svako“ u prethodnom redu, napisao je „He has his story, son“.

## Korak 1: Pokrenite server modela

Titl radi sa svakim programom na vašem računaru koji nudi API kompatibilan sa OpenAI-jem. Izaberite jedan od ova tri. **llama.cpp** je najbrži i s njim smo merili; **Ollama** i **LM Studio** su lakši ako više volite aplikaciju.

### Opcija A: llama.cpp (preporučeno)

Instalirajte ga:

- **macOS:** `brew install llama.cpp`
- **Windows:** `winget install llama.cpp`, ili preuzmite build sa [stranice izdanja llama.cpp](https://github.com/ggml-org/llama.cpp/releases) (izaberite CUDA verziju ako imate NVIDIA karticu)
- **Linux:** `brew install llama.cpp` uz Homebrew za Linux, ili preuzmite build sa [stranice izdanja llama.cpp](https://github.com/ggml-org/llama.cpp/releases)

Zatim pokrenite server u terminalu:

```sh
llama-server -hf ggml-org/gemma-3-12b-it-GGUF --port 8081 --no-mmproj --swa-full -c 2048 -np 1 --cache-ram 0
```

Prvo pokretanje preuzima model, što potraje. Ostavite terminal otvoren dok gledate video snimke.

Za TranslateGemma 4B potreban je drugi šablon za čet:

```sh
llama-server -hf bullerwins/translategemma-4b-it-GGUF:Q4_K_M --no-jinja --chat-template gemma --port 8081 --swa-full -c 2048 -np 1 --cache-ram 0
```

Za Gemma 3 4B u prvoj komandi zamenite `gemma-3-12b-it-GGUF` sa `gemma-3-4b-it-GGUF`.

Ne preskačite opcije na kraju. `--swa-full -c 2048 -np 1` ubrzava prevod oko 3 puta: Titlovi upiti su kratki (ispod 300 tokena), a bez `--swa-full` llama.cpp za svaki red ponovo obrađuje ceo upit. `-c 2048` drži keš dovoljno malim da stane u memoriju. `--cache-ram 0` isključuje keš upita u llama.cpp, koji bi inače vremenom zauzeo do 8 GB radne memorije.

**Adresa API-ja modela** u Titlu je `http://127.0.0.1:8081/v1`, što je već podrazumevana vrednost.

### Opcija B: Ollama

1. Instalirajte [Ollama](https://ollama.com/download) za vaš sistem.
2. Preuzmite model: `ollama pull gemma3:12b` (ili `gemma3:4b`).
3. Dozvolite Chrome ekstenzijama pristup Ollami. Bez toga Titl dobija „Model API returned 403“.

- **macOS:** pokrenite `launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"`, pa zatvorite i ponovo otvorite Ollamu.
- **Windows:** pokrenite `setx OLLAMA_ORIGINS "chrome-extension://*"`, pa zatvorite Ollamu iz trake sa ikonama i ponovo je pokrenite.
- **Linux:** pokrenite `sudo systemctl edit ollama`, dodajte ove redove, pa `sudo systemctl restart ollama`:

```ini
[Service]
Environment="OLLAMA_ORIGINS=chrome-extension://*"
```

U Titlu je **Adresa API-ja modela** `http://127.0.0.1:11434/v1`, a **Naziv modela** `gemma3:12b` (ili `gemma3:4b`).

### Opcija C: LM Studio

1. Instalirajte [LM Studio](https://lmstudio.ai/).
2. Potražite **gemma-3-12b** (ili **gemma-3-4b**) i preuzmite ga.
3. Otvorite karticu **Developer**, učitajte model i pokrenite server.

U Titlu je **Adresa API-ja modela** `http://127.0.0.1:1234/v1`. Za **Naziv modela** upišite ime modela kako ga LM Studio prikazuje.

## Korak 2: Povežite Titl

1. Otvorite Titlova **Podešavanja**.
2. U odeljku **Prevod** postavite **Prevodilac** na **Lokalni LLM (bolji, koristi kontekst)**.
3. Proverite **Adresu API-ja modela**, i **Naziv modela** ako koristite Ollamu ili LM Studio.
4. Kliknite **Proveri vezu**. Trebalo bi da vidite probni prevod.
5. Kliknite **Sačuvaj**.

Otvorite YouTube video, uključite Titl i izaberite jezik pod **Prevedi na**. Prvo se prevode redovi najbliži trenutnom mestu u snimku. U režimu „Unapred“, **Pauziraj dok nije spremno** čeka i na prevod, pa nikad ne vidite neprevedene redove. U režimu „Uživo“ prevod se pojavljuje trenutak posle originala.

## Ako nešto ne radi

| Šta vidite | Šta da uradite |
|---|---|
| „Prevod nije dostupan: Cannot reach the model API“ | Server nije pokrenut ili je adresa pogrešna. Pokrenite ga ponovo i kliknite **Proveri vezu**. |
| „Model API returned 403“ uz Ollamu | Podesite `OLLAMA_ORIGINS` kao u opciji B i ponovo pokrenite Ollamu. |
| Video se stalno pauzira zbog prevoda | Model je sporiji od govora. Uz llama.cpp proverite da komanda sadrži `--swa-full -c 2048 -np 1`. U suprotnom pređite na TranslateGemma 4B. |
| Prevodi su čudni za neki jezik | Ako koristite 4B, probajte Gemma 3 12B. Manji modeli teže izlaze na kraj sa ređim jezicima. |

## Da li je privatno?

Jeste. Model radi na vašem računaru, a Titl prihvata samo server modela na `127.0.0.1` ili `localhost`, pa se titlovi nikad ne šalju na internet. Prepoznavanje govora već radi lokalno uz Whisper, pa uz lokalni model ceo put, od zvuka do prevedenih titlova, ostaje na vašem računaru.
