# Blueprint Diff for GitHub Desktop: devir notu

Hedef: GitHub Desktop'ta `.uasset` / `.umap` değişikliği "This binary file has changed" yerine Unreal Blueprint ekranı gibi görünsün, farklar vurgulansın ve ilk değişiklik ekrana gelsin.

Yaklaşım: `desktop/desktop` (resmi, açık kaynak, MIT) fork'u. Klasör: `C:\Users\burki\Documents\GitHub\unreal-diff-github`. Üçüncü taraf Blueprint aracı kullanılmıyor, okuma/çizme/karşılaştırma kodu bu repoda yazıldı. Blueprint'i metne çevirmeyi Unreal'ın kendisi yapıyor.

## Durum

Doğrulananlar (Linux sandbox'ta):
- Parser ve graph karşılaştırma birim testleri geçiyor (`app/test/unit/blueprint-diff-test.ts`, `blueprint-stage-test.ts`).
- `npx tsc -p tsconfig.json --noEmit`: blueprint dosyalarında hata yok.
- Çizici (`graph-view.tsx`) örnek veriyle headless Chrome'da çizdirilip görsel olarak kontrol edildi.
- Kullanıcının Windows makinesinde: yamalar uygulandı, `npm install`, `npm run build:dev`, `npm start` çalıştı, uygulama açılıyor, Unreal motoru (`C:\Program Files\Epic Games\UE_5.8`) bulunuyor, Blueprint ekranı açılıyor ve tüm Blueprint'i gösteriyor.

Gerçek veriyle doğrulananlar (2026-12-17, Windows, UE 5.8, ProjectFarming):
- `update2` uygulandı. Export hattı (Intermediate altında stage, paralel iki Unreal çalıştırması, Python export scripti) gerçek Unreal'da çalışıyor: `AC_ToolInteraction` iki revizyonu **~11 saniyede** export edildi, stage klasörü sonra silindi.
- Parser gerçek T3D'yi okuyor, `NodeGuid`'ler dolu ve iki sürümde aynı. Diff vurgusu gerçek veride çalışıyor (`AC_ToolInteraction` 8b5ba9a → 7ad65ff: EventGraph'ta 4 eklenen / 2 değişen düğüm, yeni `CanWaterTarget` fonksiyonu).
- Kullanıcının "diff vurgulanmıyor" dediği dosyalar (`AC_GridInteraction`, `BP_GridManager`, "water effect fix" commit'i) graph olarak **gerçekten değişmemiş**: GUID'ler normalize edilince T3D'ler aynı, tek fark `LastEditedDocuments` (kayıtlı editör görünümü). Bağımlı bir Blueprint yeniden derlendiği için yeniden kaydedilmişler.

Bu oturumda düzeltilenler:
- Parser derleyicinin ürettiği ara graph'ları da listeliyordu (`ExecuteUbergraph_*`, `*_MERGED`, `EdGraph_0`, olay başına `ReceiveTick` vb.). Artık Blueprint'in `UbergraphPages`/`FunctionGraphs`/`MacroGraphs`/`DelegateSignatureGraphs` listesinde olan graph'lar ve bunların içindeki collapsed graph'lar tutuluyor (liste yoksa, örn. kopyalanmış düğümler, hepsi tutuluyor).
- Operatör düğümleri (`K2Node_PromotableOperator`, `K2Node_CommutativeAssociativeBinaryOperator`, KismetMathLibrary çağrıları) editördeki gibi `*`, `<=`, `AND`, `NOT` adlarıyla gösteriliyor.
- Hiçbir graph'ta mantık farkı yoksa üstte bilgi bandı çıkıyor (dosyanın çizilmeyen verilerde değiştiğini açıklıyor).
- Testler: `blueprint-diff-test.ts`'e iki test eklendi. 9/9 geçiyor, `tsc` temiz.

Hâlâ doğrulanmayanlar:
- Uygulamanın kendisinde (`npm start`) yeni sürüm görsel olarak denenmedi; sadece aynı kod test harness'inden çalıştırıldı.
- Çalışma dizini görünümü (commit edilmemiş değişiklik), `.umap`, AnimBP, Material.

## Yamalar ve uygulama sırası (taze `desktop/desktop` klonu üzerinde, `git apply`)

1. `blueprint-diff-for-github-desktop.patch`: ana özellik.
2. `blueprint-diff-fix1.patch`: `git archive` desen hatası düzeltmesi (artık `update2` ile geçersiz hale geldi, ama sırayı bozmamak için gerekli).
3. `blueprint-diff-update2.patch`: hızlı stage, paralel okuma, vurgulama, ilk değişikliğe odak, `repository-operation.ts`'e eklenen `'archive'` satırını geri alır.

Kullanıcının klasöründe 1, 2 ve 3 uygulanmış durumda (3. yama 2026-12-17'de uygulandı); bu oturumdaki düzeltmeler yamalarda yok, doğrudan klasörde. Değişiklikleri doğrudan klasörde yapmak daha kolay: Claude Code ile klasörü açıp düzenlemek yeterli, yamalara gerek yok.

## Mimari

```
Desktop diff ekranı
  app/src/lib/git/diff.ts          convertDiff: .uasset/.umap ise IBinaryDiff.unrealAsset = { previous, current }
  app/src/models/diff/diff-data.ts IAssetRevision(s) tipleri
  app/src/ui/diff/index.tsx        renderBinaryFile(diff) unrealAsset'i geçirir
  app/src/ui/diff/binary-file.tsx  unrealAsset varsa <BlueprintDiff/> render eder

app/src/ui/diff/blueprint-diff/
  blueprint-diff.tsx   Ana bileşen: motor yolu, yükleme, hata, graph sekmeleri, mod (Changes | Before|After), değişiklik listesi
  graph-view.tsx       SVG çizici: pan/zoom, düğüm/pin/bağlantı, durum renkleri, "Changes"/"Fit all"

app/src/lib/blueprint-diff/
  exporter.ts          Revizyonu Unreal ile T3D metnine çevirir (cache'li)
  stage-tools.ts       mirrorFolder / removeStage: geçici proje için junction + hardlink
  export-script.ts     UnrealEditor-Cmd içinde çalışan Python
  t3d-parser.ts        T3D metni -> graphs/nodes/pins/links
  graph-diff.ts        İki Blueprint'i graph graph karşılaştırır (added/removed/modified/moved)
  layout.ts            Düğüm boyutu, pin konumu, pin ve başlık renkleri
app/styles/ui/_blueprint-diff.scss   (ui.scss yerine app/styles/_ui.scss'e @import eklendi)
```

### Akış

1. `convertDiff` her `.uasset`/`.umap` için önceki ve yeni revizyonu belirler. Commit görünümünde `commitish`, çalışma dizininde `null` (önceki `HEAD`).
2. `BlueprintDiff` motoru bulur: localStorage `blueprint-diff-engine-path`, yoksa `.uproject` `EngineAssociation` ile `C:\Program Files\Epic Games\UE_<sürüm>`. Bulamazsa kullanıcıdan yol ister.
3. `exportBlueprintText` her revizyon için (iki revizyon `Promise.all` ile paralel):
   - Cache anahtarı: blob id (commit'te `rev-parse <commit>:<path>`, çalışma dizininde yol+boyut+mtime) + motor yolu. `%TEMP%\github-desktop-blueprint-diff\text\<sha1>.t3d`.
   - Cache yoksa geçici proje kurar: `<project>\Intermediate\BlueprintDiff\<rastgele>` (hardlink için proje ile aynı disk). `Content` içinde yalnızca asset'e giden klasörler gerçek, diğer alt klasörler junction, o klasördeki dosyalar hardlink (kopyaya düşer). Asset ve `.uexp`'i revizyondan yazar (`git cat-file --filters`: LFS'i de çözer). `Config` kopyalanır, `Binaries` ve `Plugins` junction, `.uproject` kopyasında `PythonScriptPlugin` ve `EditorScriptingUtilities` etkinleştirilir.
   - `UnrealEditor-Cmd.exe <uproject> -run=pythonscript -script=<py> -unattended -nullrhi -nosplash -nosound -stdout -FullStdOutLogOutput`, iş `BPDIFF_JOB` env'iyle JSON dosyasından. Zaman aşımı 10 dk. Log: `%TEMP%\github-desktop-blueprint-diff\last-unreal-log.txt`.
   - Biter bitmez `removeStage` (önce junction'ları çözer, gerçek klasörlere dokunmaz).
4. `parseBlueprintText` -> `diffBlueprints(before, after)` -> `IBlueprintDiff`.
5. Arayüz ilk "gerçek" değişikliği olan graph'ı açar, kamerayı değişen düğümlere getirir.

## Önemli teknik notlar

- GitHub Desktop **React 16.8** kullanıyor (kök `node_modules` React 19 olsa da). Sadece sınıf bileşenleri, `createRoot` yok, `React.createRef` var.
- Renderer'da Node API'leri (`fs`, `child_process`) kullanılabiliyor.
- Git çağrıları `app/src/lib/git/core.ts`'teki `git()` sarmalayıcısından geçmeli. `repository-operation.ts` bilinmeyen komutları "değiştirici" sayıp kimlik ister. Bu yüzden `archive` ve `hash-object` kullanılmıyor, `cat-file` ve `rev-parse` kullanılıyor (salt okunur listede).
- `npm start` ilk seferde geliştirme uygulamasını paketliyor ve uzun süre sessiz kalıyor. Önce `npm run build:dev` çalıştırmak hataları gösterir. Windows'ta PowerShell script engeli için: `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`.
- Projenin Node/npm gereksinimi: Node `^22.22.2 || ^24.15.0 || >=26`, npm `>= 11.17`. Kullanıcıda Node 26.15 ve npm 11.21.
- Lint: repo özel eslint kurallarını kullanıyor (`jsx-no-bind`, a11y). Blueprint dosyaları bu kurallara uymuyor (JSX'te ok fonksiyonları, `title` öznitelikleri). Build'i etkilemiyor. İstenirse temizlenebilir.
- Kullanıcı bunu fork'unda kullanıyor, upstream'e PR planı yok. Resmi uygulamanın otomatik güncellemesi gelmez: upstream'i elle merge etmek gerekir.

## Test

```
node script/test.mjs app/test/unit/blueprint-diff-test.ts app/test/unit/blueprint-stage-test.ts
npx tsc -p tsconfig.json --noEmit
```
(`app/test/unit/git/repository-operation-test.ts` sandbox'ta `keytar` native modülü olmadığı için yamadan bağımsız olarak kırık. Kullanıcının makinesinde çalışması beklenir.)

## Sıradaki işler (öncelik sırasıyla)

1. `npm run build:dev` + `npm start` ile ProjectFarming'de "water effect fix" commit'indeki `AC_ToolInteraction.uasset`'i açıp vurguyu ve bilgi bandını gözle kontrol et.
2. Sadece GUID/görünüm farkı olan dosyalar için Unreal'ı hiç çalıştırmadan "graph değişmedi" demek mümkün değil (fark ancak export sonrası görülüyor); ama dosya listesinde bu dosyaları işaretlemek için export sonucu cache'lenebilir.
3. Graph dışı değişiklikler: `NewVariables` (değişken ekleme/silme/tip), CDO varsayılanları ve bileşenler (SimpleConstructionScript) şu an gösterilmiyor. `NewVariables` T3D'de zaten var, parser'a eklenmesi kolay.
4. "Moved" değişiklikleri: `modified` düğümün değişiklik listesinde "Moved" de yazıyor, ayrı tutulabilir.
5. Eski sürümden kalan `%TEMP%\github-desktop-blueprint-diff\stage\9a016d55254c` klasörü. İçinde junction'lar olabilir: `rm -rf` ile değil, `removeStage` ile veya junction'lar `rmdir` ile tek tek kaldırılarak silinmeli (yoksa gerçek proje dosyalarına uzanabilir).
6. Eksikler: plugin içeriği (`Plugins/*/Content`), `.umap` seviye Blueprint'i, AnimBP/Material graph'ları, çalışma dizini görünümü.
7. Preferences ekranına motor yolu ayarı.
8. Lint temizliği (`jsx-no-bind`, a11y).

Not: ProjectFarming yalnızca test verisi. Orada commit/push yapılmaz, önerilmez.

## 2026-12-17 alt ajan turu (commit 0b4d188dda ve sonrası, dal `blueprint-diff`)

- Sol panel: değişkenler (VarGuid ile eşleşir; added/removed/modified/renamed) ve graph listesi.
- Kablolar Unreal gibi yatay teğetli bezier; reroute düğümleri nokta; uçlar pin dairelerine tam oturuyor (gerçek veride ölçüldü).
- Before | After senkron pan/zoom, kamera ilk değişiklikte.
- Hız: iki revizyon tek UnrealEditor-Cmd çalıştırmasında (`Name__bpdiffN` olarak stage edilir, çıktıdan son ek silinir), result.json yazılınca editör kapatılır, `-DDC=NoZenLocalFallback -nop4 -NoShaderCompile`. 10,3 sn → ~5 sn (5 farklı Blueprint'te ölçüldü).
- `.umap` şimdilik Blueprint görünümüne gitmiyor (yeniden adlandırılmış world paketi `load_asset` ile yüklenemiyor); normal "binary" görünümü.
- Açık: `prefetchBlueprintTexts` (exporter.ts) hiçbir yerden çağrılmıyor; commit seçilince çağrılırsa tıklama anında hazır olur. Widget Blueprint ağacı ve `LocalVariables` diff'lenmiyor. Uygulama içinde (`npm start`) gözle denenmedi; `.bpdiff-preview/preview.html` gerçek bileşenle statik önizleme.
- Ön yükleme bağlandı (`app/src/lib/blueprint-diff/prefetch.ts`, `app-store.ts` `loadChangedFilesForCurrentSelectionReadCore`): commit seçilince en fazla 8 değişen `.uasset`'in iki sürümü tek Unreal çalıştırmasında hazırlanır. Ölçüm: 3 Blueprint / 6 sürüm 6,8 sn, sonra hepsi önbellekten. `.umap` gösterilmeyecek (kullanıcı kararı).
