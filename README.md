# GIF-verkstan

Webbapp (PWA) som gör GIF av video och redigerar befintliga GIF:ar. Allt sker på enheten, inget laddas upp.

- **Trimma** på en filmremsa, med 0,1 s finjustering och zoom för långa klipp
- **Beskär** fritt, i fasta proportioner eller exakta pixlar. Rotera och spegla
- **Hastighet** 0,1–10× eller önskad längd i sekunder, framåt, baklänges eller bumerang. Klippet kan delas upp i delar med olika hastighet och mjuka övergångar
- **Storlek**, **FPS** och **kvalitet**, med löpande uppskattning av filstorleken
- **Max filstorlek**: upplösningen sänks automatiskt tills GIF:en får plats
- Fungerar offline, kan installeras och tar emot filer via Androids delameny

## Publicera

Inget byggsteg. Settings → Pages → *Deploy from a branch* → välj branch och `/ (root)`.

## Köra lokalt

    python3 -m http.server 8000

## Test

    node tests/e2e.cjs      # kräver playwright och ffmpeg

## Uppbyggnad

| Fil | Ansvar |
| --- | --- |
| `js/app.js` | Gränssnitt och tillstånd |
| `js/timeline.js`, `js/cropper.js` | Filmremsa och beskärningsram |
| `js/source.js` | Läser video (WebCodecs, annars `<video>`) och GIF |
| `js/pipeline.js` | Redigeringsval → bildrutor, storleksuppskattning |
| `js/encoder.js` | Skillnad mellan rutor, trådpool, skriver filen |
| `js/gif-image.js` | Palett, dithering och LZW för en ruta |
| `js/gif-decode.js` | GIF-läsare |
| `sw.js` | Offline och mottagning av delade filer |

Nya filer måste läggas till i listan i `sw.js` för att finnas offline.

Tredjepart i `vendor/`: [Mediabunny](https://mediabunny.dev) (MPL-2.0) och [gifenc](https://github.com/mattdesl/gifenc) (MIT).
