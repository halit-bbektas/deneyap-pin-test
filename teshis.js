// Bağlantı arıza analizi: kart bilgisayarda görünmüyor ya da bağlanamıyorsa kullanıcıya sırayla soru
// sorar ve arızalı olabilecek parçayı, nedenini ve ne yapılacağını söyler.
//
// Ölçüm yerleri modelin resmî pin sırasından (ETIKETLER) hesaplanır: kart düzenekte sol sıra b,
// sağ sıra i sütunundadır; aynı satırdaki a / j delikleri o pine bağlıdır ve boştur.

let D = null;                 // app.js'ten gelenler: MODELLER, ETIKETLER, testBaslat, listeyeKaydet, kacis
let ctx = {};                 // model, usb ("uart" | "yerlesik" | null)
let yol = [];                 // [{ id, cevap }]
let suanki = "basla";

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ yardımcılar

function model() { return D.MODELLER.find((m) => m.ad === ctx.model) || null; }
const uart = () => ctx.usb === "uart";
const yerlesik = () => ctx.usb === "yerlesik";
const gModeli = () => ctx.model === "Deneyap Kart G";
// EN hattı doğruysa (ya da ölçülemediyse) varılan sonuç
const enSonrasi = () => (ctx.yanitsiz ? "R_YANITSIZ" : uart() ? "R_CP2102" : yerlesik() ? "R_YERLESIK" : "R_USB_GENEL");

// Pinin yeri: "5V pini (breadboard'da a15)". karsi: bu taraftan farklı taraftaki GND seçilir (uçlar komşu pinlere kaymasın).
function pinBul(ad, karsiTaraf = null) {
  const m = model();
  if (!m) return null;
  const et = D.ETIKETLER[m.etiket];
  const adaylar = [];
  et.sol.forEach((x, i) => { if (x === ad) adaylar.push({ taraf: "L", satir: i + 1 }); });
  et.sag.forEach((x, i) => { if (x === ad) adaylar.push({ taraf: "R", satir: i + 1 }); });
  if (!adaylar.length) return null;
  return (karsiTaraf && adaylar.find((a) => a.taraf !== karsiTaraf)) || adaylar[0];
}

function yer(p) { return p ? `${p.taraf === "L" ? "a" : "j"}${p.satir}` : ""; }

// Ölçüm cümlesi: "siyah ucu GND (j1), kırmızı ucu 5V (a15)"
function olcum(hedef) {
  const h = pinBul(hedef);
  const g = pinBul("GND", h?.taraf);
  const yaz = (ad, p) => `<b>${ad}</b> pinine${p ? ` (breadboard'da <span class="delik">${yer(p)}</span>)` : ""}`;
  return `siyah ucu ${yaz("GND", g)}, kırmızı ucu ${yaz(hedef, h)} değdir`;
}

function olcumIpucu() {
  return model()
    ? `Kart düzenekteyse ucu doğrudan pine değil, yanındaki harf-numaralı boş deliğe takılı bir jumper'ın ucuna değdirmek en güvenlisidir.
       Uçlar aynı anda komşu iki pine değerse kısa devre olur.`
    : `Pin adları kartın üstünde yazar. Uçlar aynı anda komşu iki pine değerse kısa devre olur; dikkatli ol.`;
}

const uyar = (metin) => `<div class="not uyari kucuk-not">${metin}</div>`;

// ------------------------------------------------------------------ soru ağacı
// Soru: { soru, aciklama?, ipucu?, arac?, secenekler: [[yazı, sonraki, (ctx)=>void?]] }
// Sonuç: { sonuc: "bozuk" | "kontrol" | "ok", baslik, parca, neden, yap: [...], eylem?, secenekler? }

const AGAC = {
  basla: {
    soru: "Kartın üstünde hangi model yazıyor?",
    aciklama: "Model adı kartın üstünde ya da arkasında yazar. Ölçüm yerleri ve olası arızalar modele göre değişir.",
    secenekler: () => [
      ...D.MODELLER.map((m) => [m.ad, m.ad === "Deneyap Kart G" ? "anahtar" : "isik", () => {
        ctx.model = m.ad;
        ctx.usb = m.islemci === "ESP32" ? "uart" : "yerlesik";
      }]),
      ["Bilmiyorum", "isik", () => { ctx.model = null; ctx.usb = null; }],
    ],
  },

  anahtar: {
    soru: "Kartın aç/kapa anahtarı AÇIK konumda mı?",
    aciklama: "Deneyap Kart G'de pil kullanımı için bir aç/kapa anahtarı bulunur. Anahtar kapalıyken kart çalışmaz.",
    secenekler: [["Açık, yine de görünmüyor", "isik"], ["Kapalıydı, açınca düzeldi", "R_ANAHTAR"]],
  },

  isik: {
    soru: "USB kablosu takılıyken kartta herhangi bir ışık yanıyor mu?",
    aciklama: "Güç ışığı ya da RGB LED olabilir. Işık soluk olabilir; kartın üstüne elinle gölge yaparak bak.",
    secenekler: [["Evet, bir ışık yanıyor", "aygit"], ["Hayır, hiç ışık yok", "kablo"]],
  },

  kablo: {
    soru: "Kabloyu ve USB girişini değiştir. Şimdi ışık yanıyor mu?",
    aciklama: `<ol class="mini-liste">
      <li>Başka bir kartta <b>çalıştığını bildiğin</b> bir kablo kullan. Kopuk ya da çok ince bir kablo karta güç bile vermeyebilir.</li>
      <li>Bilgisayarın <b>başka bir USB girişine</b> doğrudan tak; USB çoğaltıcı (hub) ve uzatma kablosu kullanma.</li></ol>`,
    secenekler: [["Evet, şimdi yanıyor", "aygit", () => { ctx.kabloDegisti = true; }], ["Hâlâ yanmıyor", "olcum"]],
  },

  olcum: {
    soru: "Elinde multimetre (ölçü aleti) var mı?",
    aciklama: "Karta güç gelmiyor gibi görünüyor. Arızanın tam yerini bulmak için iki gerilim ölçeceğiz; ölçüm karta zarar vermez.",
    secenekler: () => [["Var", gModeli() ? "olc3v3" : "olc5v"], ["Yok", "R_OLCUMSUZ"]],
  },

  olc5v: {
    soru: "5V pinindeki gerilim kaç volt?",
    aciklama: () => `Kart USB'ye takılıyken multimetreyi <b>DC gerilim (V⎓, 20 V)</b> kademesine al, ${olcum("5V")}.`,
    ipucu: () => olcumIpucu(),
    secenekler: [["4,5 – 5,3 V", "olc3v3"], ["1 – 4,5 V arası", "R_5V_DUSUK"], ["0 V ya da 1 V'tan az", "kisa5v"]],
  },

  kisa5v: {
    soru: "5V ile GND arasında kısa devre var mı?",
    aciklama: () => `Kartı <b>USB'den çıkar</b>. Multimetreyi <b>süreklilik (bip)</b> ya da <b>200 Ω</b> kademesine al, ${olcum("5V")}.`,
    secenekler: [["Bip sesi geliyor ya da 10 Ω'dan az", "R_5V_KISA"], ["Bip yok, değer yüksek", "R_USB_GIRIS"]],
  },

  olc3v3: {
    soru: "3V3 pinindeki gerilim kaç volt?",
    aciklama: () => `Kart USB'ye takılıyken multimetre <b>DC gerilim (V⎓, 20 V)</b> kademesinde, ${olcum("3V3")}.` +
      (gModeli() ? " (Kart G'de 5V pini olmadığı için doğrudan 3V3 ölçülür.)" : ""),
    ipucu: () => olcumIpucu(),
    secenekler: [
      ["3,2 – 3,4 V", "aygit", () => { ctx.gucTamam = true; }],
      ["0,1 – 3,1 V (düşük)", "kisa3v3", () => { ctx.dusuk = true; }],
      ["0 V", "kisa3v3", () => { ctx.dusuk = false; }],
      ["3,6 V'tan fazla", "R_REG_YUKSEK"],
    ],
  },

  kisa3v3: {
    soru: "3V3 ile GND arasındaki direnç ne kadar?",
    aciklama: () => `Kartı <b>USB'den çıkar</b>. Multimetreyi <b>süreklilik (bip)</b> ya da <b>200 Ω</b> kademesine al, ${olcum("3V3")}.
      Değer önce küçük başlayıp yükselebilir; 3 saniye bekleyip oku.`,
    secenekler: [["Bip sesi geliyor ya da 10 Ω'dan az", "R_3V3_KISA"], ["10 – 100 Ω arası", "R_3V3_YUK"], ["100 Ω'dan fazla", "R_REG"]],
  },

  aygit: {
    soru: "Aygıt Yöneticisi'nde kart görünüyor mu?",
    aciklama: `<ol class="mini-liste">
      <li>Windows'ta <b>Başlat</b> düğmesine sağ tıkla → <b>Aygıt Yöneticisi</b>.</li>
      <li>Kartı USB'den çıkar, 3 saniye bekle, yeniden tak ve listeyi izle.</li></ol>`,
    arac: true,
    secenekler: [
      ["\"Bağlantı noktaları (COM ve LPT)\" altında yeni bir COM çıkıyor", "com"],
      ["Sarı ünlemli bir aygıt ya da \"Bilinmeyen USB Aygıtı\" çıkıyor", "unlem"],
      ["Hiçbir şey değişmiyor", "hicbir"],
    ],
  },

  unlem: {
    soru: "Sarı ünlemli aygıtın adı ne?",
    secenekler: [
      ["CP2102 / CP210x USB to UART Bridge", "R_SURUCU"],
      ["Bilinmeyen USB Aygıtı (Aygıt Tanımlayıcısı İsteği Başarısız)", "R_USB_SINYAL"],
      ["Başka bir ad", "R_SURUCU_GENEL"],
    ],
  },

  hicbir: {
    soru: "Bu kabloyla başka bir kart (ya da telefon) bilgisayarda görünüyor mu?",
    aciklama: "Telefon şarj kablolarının çoğu sadece güç taşır: kartın ışığı yanar ama bilgisayar kartı hiç görmez.",
    secenekler: () => [
      ["Evet, kablo veri taşıyor", uart() ? "R_CP2102" : "yukleme"],
      ["Bilmiyorum / denemedim", "R_KABLO"],
    ],
  },

  yukleme: {
    soru: "Kartı yükleme moduna al. Şimdi yeni bir aygıt çıkıyor mu?",
    aciklama: `<ol class="mini-liste">
      <li>Karttaki <b>BUT</b> düğmesini basılı tut.</li>
      <li>Basılı tutarken <b>RESET</b> düğmesine bas ve bırak.</li>
      <li><b>BUT</b>'u bırak, Aygıt Yöneticisi'ni izle.</li></ol>`,
    arac: true,
    secenekler: () => [
      ["Evet, şimdi bir aygıt çıktı", "R_PROGRAM"],
      ["Hayır, yine bir şey yok", pinBul("EN") || !model() ? "en" : "R_YERLESIK"],
    ],
  },

  en: {
    soru: "EN pinindeki gerilim kaç volt?",
    aciklama: () => `EN pini işlemcinin çalışma izni (reset) hattıdır. Kart USB'ye takılıyken multimetre <b>DC gerilim</b> kademesinde, ${olcum("EN")}.`,
    ipucu: () => olcumIpucu(),
    secenekler: () => [
      ["3,2 – 3,4 V", enSonrasi()],
      ["0 V ya da 1 V'tan az", "R_EN"],
      ["Multimetrem yok", enSonrasi()],
    ],
  },

  com: {
    soru: "\"Kartı Bağla ve Test Et\"e basınca ne oluyor?",
    aciklama: "Kart bilgisayarda görünüyor; yani güç ve USB bağlantısı çalışıyor. Sorun kartla konuşma aşamasında.",
    arac: true,
    secenekler: [
      ["Açılan listede kart yok", "R_LISTE_YOK"],
      ["\"Port açılamadı\" diyor", "R_PORT_MESGUL"],
      ["\"Karta bağlanılamadı\" diyor, yükleme başlamıyor", "sync"],
      ["Bağlantı kopuyor ya da port kaybolup geri geliyor", "R_DONGU"],
      ["Yükleme bitti ama \"test sonucunu göndermedi\" diyor", "R_YANIT_YOK"],
    ],
  },

  sync: {
    soru: "Elle yükleme modunu dene. Oldu mu?",
    aciklama: `<ol class="mini-liste">
      <li><b>BUT</b>'u basılı tut, <b>RESET</b>'e bas-bırak, <b>BUT</b>'u bırak.</li>
      <li>Hemen "Kartı Bağla ve Test Et"e bas.</li></ol>`,
    secenekler: () => [
      ["Evet, bu sefer yüklendi", uart() ? "R_OTO_RESET" : "R_PROGRAM"],
      ["Hayır, yine bağlanamadı", pinBul("EN") || !model() ? "en" : "R_YANITSIZ", () => { ctx.yanitsiz = true; }],
    ],
  },

  // ---------------------------------------------------------------- sonuçlar

  R_ANAHTAR: {
    sonuc: "ok", baslik: "Kart sağlam: anahtar kapalıydı",
    parca: "Aç/kapa anahtarı",
    neden: "Anahtar kapalıyken karta güç gitmez.",
    yap: ["Anahtarı açık bırakıp testi başlat."],
    eylem: "test",
  },

  R_OLCUMSUZ: {
    sonuc: "kontrol", baslik: "Karta güç gelmiyor",
    parca: "Sırayla en olası: USB soketi, girişteki koruma parçası, 3,3 V regülatörü ya da güç hattında kısa devre",
    neden: "Sağlam kablo ve USB girişiyle de hiç ışık yanmıyorsa güç kartın içinde bir yerde kesiliyor. Hangi parça olduğunu ancak ölçüm söyler.",
    yap: [
      "Kartı 10 saniye takıp çıkar, sonra kartın üstündeki parçalara ve modüle parmağının ucuyla dokun. Belirgin ısınan bir parça varsa kartta kısa devre vardır: kartı tekrar takma.",
      "USB soketine bak: oynuyor, eğilmiş ya da bacakları kalkmışsa arıza sokettedir.",
      "Bir multimetre bulunca analizi baştan yap; arızanın yeri tam olarak bulunur.",
    ],
  },

  R_5V_DUSUK: {
    sonuc: "kontrol", baslik: "5 V gerilimi düşük",
    parca: "USB kablosu / bilgisayarın USB girişi, ya da kartta fazla akım çeken bir parça",
    neden: "Kart 5 V yerine daha düşük bir gerilim alıyor. İnce ya da uzun kablolar, ön paneldeki USB girişleri ve çoğaltıcılar gerilimi düşürür. Kartta kısa devreye yakın bir arıza da çok akım çekip gerilimi düşürebilir.",
    yap: [
      "Kısa, kaliteli bir kablo ve bilgisayarın arkasındaki USB girişlerinden birini dene.",
      "Gerilim hâlâ düşükse kartı USB'den çıkar, 5V ile GND arasını bip kademesinde ölç: 100 Ω'dan az ise kartta güç hattında arıza vardır, kartı ayır.",
    ],
    secenekler: [["Düzeldi, şimdi 4,5 V'un üstünde", "olc3v3"]],
  },

  R_5V_KISA: {
    sonuc: "bozuk", baslik: "5 V hattında kısa devre",
    parca: "USB soketi (lehim köprüsü), girişteki koruma diyotu ya da kondansatör, ya da regülatörün girişi",
    neden: "5 V hattı GND'ye kısa devre olduğu için bilgisayar kendini korumak için o USB girişinin gücünü kesiyor. Karta hiç gerilim ulaşmıyor.",
    yap: [
      "Kartı bir daha takma; bilgisayar \"USB aşırı akım\" uyarısı verdiyse kapat.",
      "USB soketinin bacaklarına büyüteçle bak: komşu bacaklar lehimle birleşmiş ya da sokete metal bir parça girmiş olabilir. Temizlenebilecek bir şey varsa temizleyip tekrar ölç.",
      "Kısa devre sürüyorsa onarım lehim gerektirir; kartı \"5 V kısa devre\" diye etiketleyip ayır.",
    ],
  },

  R_USB_GIRIS: {
    sonuc: "bozuk", baslik: "USB girişi gerilimi karta iletmiyor",
    parca: "USB soketi ya da girişteki koruma parçası (sigorta / diyot)",
    neden: "Kablo ve bilgisayar sağlam olduğu halde 5V pinine gerilim gelmiyor ve kısa devre de yok. Soketin bacakları ya da lehimi kopmuş, ya da girişteki koruma parçası açık devre olmuş.",
    yap: [
      "Soketi parmağınla hafifçe oynat: hareket ediyorsa lehimi kopmuştur.",
      "Soket sağlam görünüyorsa arıza girişteki koruma parçasındadır.",
      "Onarım: soketin yeniden lehimlenmesi ya da koruma parçasının değiştirilmesi (lehim gerektirir). Kartı \"USB girişi arızalı\" diye etiketle.",
    ],
  },

  R_REG_YUKSEK: {
    sonuc: "bozuk", baslik: "Tehlikeli: 3V3 hattında aşırı gerilim",
    parca: "3,3 V regülatörü (içten kısa devre)",
    neden: "Regülatör 5 V'u düşürmeden geçiriyor. İşlemci ve diğer parçalar 3,6 V'un üstünde zarar görür.",
    yap: [
      "Kartı hemen USB'den çıkar ve tekrar takma.",
      "Bu gerilimle çalışmış bir kartta işlemci ve sensörler de zarar görmüş olabilir; regülatör değişse bile kart güvenilir olmayabilir.",
      "Kartı \"regülatör arızalı, aşırı gerilim\" diye etiketleyip ayır.",
    ],
  },

  R_3V3_KISA: {
    sonuc: "bozuk", baslik: "3,3 V hattında kısa devre",
    parca: "3,3 V hattına bağlı bir parça: çoğunlukla işlemci modülü, bir kondansatör ya da regülatörün kendisi",
    neden: "Hatta bağlı bir parça içten kısa devre olmuş. Genellikle bir pine 5 V verilmesi, ters besleme ya da karta metal bir parçanın değmesi sonucu olur. Regülatör kısa devreyi besleyemediği için gerilim yok.",
    yap: [
      "Önce kartın altına ve pinlerin arasına bak: lehim artığı, tel parçası ya da iletken bir şey varsa temizle ve tekrar ölç.",
      "Kısa devre sürüyorsa karta dışarıdan güç verme: kısa devre olan parça ısınıp yanabilir.",
      "Kısa devre yapan parça, akım sınırlı bir laboratuvar güç kaynağıyla besleyip hangi parçanın ısındığına bakılarak bulunur; bu işi deneyimli birine bırak. Kartı \"3V3 kısa devre\" diye etiketleyip ayır.",
    ],
  },

  R_3V3_YUK: {
    sonuc: "bozuk", baslik: "3,3 V hattında aşırı akım çeken bir parça var",
    parca: "Çoğunlukla işlemci modülü (yarı bozuk, akım sızdırıyor)",
    neden: "Direncin bu kadar düşük olması, hatta bir parçanın normalden çok akım çektiğini gösterir. Regülatör bu yükü taşıyamadığı için gerilim düşük ya da sıfır.",
    yap: [
      "Kartı 10 saniye USB'ye takıp çıkar, sonra parmağının ucuyla modüle ve kartın üstündeki küçük parçalara dokun: belirgin ısınan parça arızalıdır.",
      "Isınan parça işlemci modülüyse onarım çoğunlukla kartın değerine değmez; kartı ayır.",
      "Dışarıdan 3,3 V verme yöntemini deneme; arızalı parça ısınır.",
    ],
  },

  R_REG: {
    sonuc: "bozuk", baslik: "3,3 V regülatörü arızalı",
    parca: "3,3 V regülatörü",
    neden: () => (ctx.dusuk
      ? "Karta 5 V geliyor ve hatta kısa devre yok, ama regülatör yeterli gerilim veremiyor: regülatör zayıflamış."
      : "Karta 5 V geliyor ve hatta kısa devre yok, ama 3,3 V'a çevrilmiyor: regülatör arızalı (çoğunlukla aşırı akım ya da ters bağlama sonrası)."),
    yap: [
      "Kalıcı çözüm regülatörün değiştirilmesidir (lehim gerektirir).",
      "Kartın geri kalanını test etmek için geçici yöntem (ileri seviye): Kartı USB'den çıkar. Sağlam bir Deneyap kartı USB'ye tak; onun 3V3 pinini arızalı kartın 3V3 pinine, GND'sini GND'sine jumper ile bağla. 5V pinlerini birbirine bağlama. Sonra arızalı kartı da kendi kablosuyla bilgisayara tak.",
      "Sağlam kartın regülatörü ısınırsa ya da sağlam kartın ışığı sönerse bağlantıyı hemen sök: arızalı kartta kısa devre vardır.",
      "Kart böyle görünürse pin ve parça testlerini yapabilirsin; test bitene kadar bağlantıyı sökme.",
    ],
    secenekler: [["Dışarıdan besledim, ışık yandı: devam et", "aygit", () => { ctx.disBesleme = true; }]],
  },

  R_SURUCU: {
    sonuc: "ok", baslik: "Kart büyük olasılıkla sağlam: sürücü eksik",
    parca: "Bilgisayardaki CP210x sürücüsü",
    neden: "Deneyap Kart ve 1A, bilgisayarla CP2102 çipiyle konuşur. Windows çipi görüyor ama sürücüsü kurulu değil.",
    yap: [
      `<a href="https://www.silabs.com/developers/usb-to-uart-bridge-vcp-drivers" target="_blank" rel="noopener">CP210x sürücüsünü</a> indir ve kur ("CP210x Windows Drivers").`,
      "Kartı çıkarıp yeniden tak; \"Bağlantı noktaları (COM ve LPT)\" altında \"Silicon Labs CP210x\" görünmeli.",
      "Sonra testi başlat.",
    ],
    eylem: "test",
  },

  R_SURUCU_GENEL: {
    sonuc: "kontrol", baslik: "Windows aygıtı görüyor ama sürücüsünü bulamamış",
    parca: "Bilgisayardaki sürücü",
    neden: "Kart USB'de kendini tanıtıyor; donanım büyük olasılıkla sağlam.",
    yap: [
      "Aygıta sağ tıkla → Sürücüyü güncelleştir → Sürücüleri otomatik olarak ara.",
      "Adında \"JTAG\", \"ESP32\" ya da \"USB Seri\" geçiyorsa Windows 10/11 kendi sürücüsünü kullanır: Windows Update'i çalıştırıp kartı yeniden tak.",
      "Adında \"CH340\" ya da \"CH9102\" geçiyorsa kart bir klon kart olabilir; WCH CH340 sürücüsünü kur.",
    ],
    eylem: "test",
  },

  R_USB_SINYAL: {
    sonuc: "bozuk", baslik: "USB veri hattında sorun var",
    parca: () => (uart()
      ? "Sırayla en olası: kablo, USB soketinin veri bacakları (D+ / D−), USB çipi (CP2102)"
      : yerlesik()
        ? "Sırayla en olası: kablo, USB soketinin veri bacakları (D+ / D−), işlemcinin USB bacakları ya da 40 MHz kristali"
        : "Sırayla en olası: kablo, USB soketinin veri bacakları (D+ / D−), USB çipi ya da işlemcinin USB bacakları"),
    neden: "Bilgisayar bir aygıtın takıldığını fark ediyor ama onunla düzgün konuşamıyor: veri sinyalleri bozuk geliyor.",
    yap: () => [
      "Başka bir veri kablosu ve başka bir USB girişi dene. Sorun çoğunlukla kablodadır.",
      ...(uart() ? [] : ["Yükleme modunu dene: BUT'u basılı tut, RESET'e bas-bırak, BUT'u bırak. Bu sefer düzgün görünüyorsa kartın içindeki program USB'yi bozuyordur: \"Gelişmiş\" kutusundan test yazılımını yeniden yükle."]),
      "USB soketinin karta lehimli bacaklarını büyüteçle incele; soket oynuyorsa lehimi kopmuştur.",
      ...(uart() ? ["USB çipi arızalıysa işlemci büyük olasılıkla sağlamdır: kart ayrı bir USB-TTL dönüştürücüyle (3,3 V) TX, RX ve GND pinlerinden programlanabilir (ileri seviye)."] : []),
    ],
    secenekler: () => (uart() ? [] : [["Yükleme modunda düzgün göründü", "R_PROGRAM"]]),
  },

  R_KABLO: {
    sonuc: "kontrol", baslik: "Kablo sadece şarj kablosu olabilir",
    parca: "USB kablosu",
    neden: "Kartın ışığı yanıyor, yani güç geliyor; ama bilgisayar hiçbir aygıt görmüyor. Bu durumun en sık sebebi veri telleri olmayan şarj kablosudur.",
    yap: ["Başka bir kartta ya da telefonda veri aktardığını bildiğin bir kabloyla tekrar dene.", "Yine görünmüyorsa \"Geri\" ile dön ve \"Evet, kablo veri taşıyor\"u seç."],
    eylem: "test",
  },

  R_CP2102: {
    sonuc: "bozuk", baslik: "USB çipi (CP2102) bilgisayara bağlanmıyor",
    parca: "USB çipi (CP2102) ya da USB soketinin veri bacakları",
    neden: "Kartta güç var, kablo veri taşıyor ama bilgisayar hiçbir aygıt görmüyor. Deneyap Kart ve 1A'da bilgisayarla konuşan parça CP2102 çipidir; bu çip işlemciden bağımsız olarak bilgisayarda görünmelidir. Görünmüyorsa çip, onun beslemesi ya da soketin veri bacakları arızalı.",
    yap: [
      "USB soketinin bacaklarını büyüteçle incele; başka bir kabloyla bir kez daha dene.",
      "İşlemci büyük olasılıkla sağlamdır: ayrı bir USB-TTL dönüştürücüyle (CP2102 ya da CH340 modülü, 3,3 V) kartın TX, RX ve GND pinlerine bağlanıp BUT basılıyken RESET'e basarak programlanabilir (ileri seviye).",
      "Kalıcı çözüm: CP2102'nin değiştirilmesi (lehim gerektirir). Kartı \"USB çipi arızalı\" diye etiketle.",
    ],
  },

  R_PROGRAM: {
    sonuc: "ok", baslik: "Donanım sağlam: karttaki program USB'yi kapatıyor",
    parca: "Kartın içindeki program (donanım arızası değil)",
    neden: "Kartta yüklü program USB'yi kapatıyor, kartı uykuya sokuyor ya da açılır açılmaz çöküyor. Yükleme modunda kart göründüğüne göre USB ve işlemci çalışıyor.",
    yap: [
      "Kart yükleme modundayken (BUT basılıyken RESET) aşağıdaki düğmeye bas: test yazılımı zorla yüklenir.",
      "Mini ve Mini v2'de yükleme bitince RESET'e basman istenebilir.",
    ],
    eylem: "zorla",
  },

  R_YERLESIK: {
    sonuc: "bozuk", baslik: "İşlemci USB'de hiç görünmüyor",
    parca: "Sırayla en olası: 40 MHz kristal, işlemcinin USB bacakları, USB soketinin veri bacakları, işlemcinin kendisi",
    neden: () => `Güç ${ctx.gucTamam ? "ölçüldü ve doğru" : "var"}, ama işlemci yükleme modunda bile bilgisayarda görünmüyor. Bu kartlarda USB doğrudan işlemcinin içindedir: işlemci saatini veren kristal çalışmazsa ya da USB bacakları hasarlıysa kart hiç görünmez.`,
    yap: [
      "USB soketinin veri bacaklarını büyüteçle incele ve başka bir kabloyla bir kez daha dene.",
      "Kart breadboard'daysa çıkarıp tek başına dene.",
      "Kristal ya da işlemci arızası onarım gerektirir; çoğunlukla kart parça kaynağı olarak ayrılır. Kartı \"USB'de görünmüyor\" diye etiketle.",
    ],
  },

  R_USB_GENEL: {
    sonuc: "bozuk", baslik: "Kart USB'de hiç görünmüyor",
    parca: "Modele göre: Deneyap Kart ve 1A'da USB çipi (CP2102); v2, 1A v2, Mini ve G'de işlemcinin USB bacakları ya da 40 MHz kristali. Her modelde USB soketinin veri bacakları da olabilir.",
    neden: "Kartta güç var, kablo veri taşıyor, ama bilgisayar yükleme modunda bile hiçbir aygıt görmüyor.",
    yap: [
      "Kartın üstündeki model yazısını bulup analizi modeli seçerek baştan yap; sonuç daha kesin olur.",
      "USB soketinin karta lehimli bacaklarını büyüteçle incele ve başka bir kabloyla bir kez daha dene.",
      "Onarım lehim gerektirir; kartı \"USB'de görünmüyor\" diye etiketle.",
    ],
  },

  R_EN: {
    sonuc: "bozuk", baslik: "EN (reset) hattı sıfırda kalıyor",
    parca: "RESET düğmesi ya da EN hattındaki kondansatör / direnç",
    neden: "EN pini 3,3 V olmalıydı. 0 V'ta kaldığı için işlemci sürekli sıfırlanmış durumda bekliyor ve hiç çalışmıyor.",
    yap: [
      "Kart breadboard'daysa çıkar: EN pinine bir jumper ya da GND hattı değiyor olabilir. Çıkarınca düzeliyorsa kart sağlamdır.",
      "RESET düğmesine birkaç kez bas-bırak; mekanizma sıkışmış olabilir. Düğmenin çevresinde lehim artığı var mı bak.",
      "Sürerse onarım (düğme ya da kondansatör değişimi) lehim gerektirir.",
    ],
  },

  R_LISTE_YOK: {
    sonuc: "kontrol", baslik: "Port listede görünmüyor",
    parca: "Bilgisayardaki port / sürücü",
    neden: "Site listede yalnızca Deneyap kartlarında kullanılan USB çiplerini gösterir. Aygıt Yöneticisi'ndeki COM başka bir aygıta (Bluetooth, başka bir dönüştürücü) ait olabilir.",
    yap: [
      "Aşağıdaki \"Bilgisayarın gördüğü portları göster\" düğmesine bas ve listede kartın portunu seç; uygulama portun ne olduğunu söyler.",
      "Listede yalnızca \"Bluetooth\" portları varsa kart bilgisayarda görünmüyor demektir: \"Geri\" ile dönüp \"Hiçbir şey değişmiyor\"u seç.",
    ],
    arac: true,
  },

  R_PORT_MESGUL: {
    sonuc: "ok", baslik: "Port başka bir program tarafından kullanılıyor",
    parca: "Bilgisayardaki başka bir program (kart arızası değil)",
    neden: "Bir seri port aynı anda tek bir program tarafından açılabilir.",
    yap: [
      "Deneyap Kart IDE / Arduino IDE'nin Seri Monitörünü ve bu sitenin başka sekmelerini kapat.",
      "3D yazıcı, Cura, terminal programları gibi seri port kullanan programları kapat.",
      "Kartı çıkarıp tak ve testi yeniden başlat. Olmazsa tarayıcıyı tamamen kapatıp aç.",
    ],
    eylem: "test",
  },

  R_OTO_RESET: {
    sonuc: "kontrol", baslik: "Otomatik yükleme devresi arızalı",
    parca: "Otomatik yükleme devresi (USB çipinin DTR/RTS hatlarındaki iki küçük transistör ve dirençleri)",
    neden: "Bilgisayar normalde işlemciyi bu devreyle kendiliğinden yükleme moduna alır. Elle yükleme modu çalıştığına göre işlemci, USB çipi ve flash sağlam; yalnız bu devre çalışmıyor.",
    yap: [
      "Kart kullanılabilir: her yüklemede BUT basılıyken RESET'e basarak elle yükleme moduna al.",
      "Kartı \"elle yükleme\" diye etiketle. Onarım: transistörlerin değiştirilmesi (lehim gerektirir).",
    ],
    eylem: "test",
  },

  R_YANITSIZ: {
    sonuc: "bozuk", baslik: "Kart görünüyor ama işlemci cevap vermiyor",
    parca: () => (uart()
      ? "Sırayla en olası: TX/RX hattı (kısa devre ya da kopukluk), işlemcinin kristali, flash, işlemcinin kendisi"
      : "Sırayla en olası: kartın sürekli yeniden başlaması (güç), flash, işlemcinin kendisi"),
    neden: () => (uart()
      ? "Bilgisayar USB çipini (CP2102) görüyor, ama işlemci yükleme komutlarına cevap vermiyor. Çip ile işlemci arasındaki TX/RX hattı kesik ya da kısa devre olabilir, ya da işlemci hiç çalışmıyordur."
      : "Port açılıyor ama işlemci yükleme komutlarına cevap vermiyor."),
    yap: [
      "Kartı breadboard'dan çıkarıp USB'ye tek başına tak ve bir kez daha dene: TX/RX'e değen bir jumper olabilir.",
      "Yardım → Teknik kayıt'ı aç: \"rst:\" ile başlayan satırlar sürekli tekrarlıyorsa kart açılıp çöküyordur; sebep çoğunlukla güçtür (3V3 gerilimini ölç).",
      "Sürerse kart onarım ister; \"işlemci cevap vermiyor\" diye etiketleyip ayır.",
    ],
    secenekler: [["3V3 gerilimini ölçeceğim", "olc3v3"]],
  },

  R_DONGU: {
    sonuc: "kontrol", baslik: "Kart sürekli yeniden başlıyor",
    parca: "Sırayla en olası: besleme (kablo, USB girişi, 3,3 V regülatörü) ya da karttaki program",
    neden: "Kart açılıp kısa sürede yeniden başlıyor: ya içindeki program çöküyor ya da besleme gerilimi yük gelince düşüyor (düşük gerilim sıfırlaması). Teknik kayıtta \"Brownout detector was triggered\" görüyorsan sebep kesin olarak güçtür.",
    yap: [
      "Kısa, kaliteli bir kablo ve bilgisayarın arkasındaki bir USB girişini dene.",
      "Yükleme moduna al (BUT basılıyken RESET) ve \"Gelişmiş\" kutusuyla test yazılımını yeniden yükle. Döngü durursa sorun eski programdaydı.",
      "Test yazılımı yüklendikten sonra parça testlerindeki \"Güç dayanıklılığı\" testi regülatörü yük altında dener.",
      "Döngü yükleme modunda da sürüyorsa 3V3 gerilimini ölç.",
    ],
    secenekler: [["3V3 gerilimini ölçeceğim", "olc3v3"]],
    eylem: "zorla",
  },

  R_YANIT_YOK: {
    sonuc: "kontrol", baslik: "Test yazılımı yüklendi ama çalışmıyor",
    parca: "Sırayla en olası: kartın düzenekteki yeri, besleme, flash ya da PSRAM",
    neden: "Yükleme başarılı olduğuna göre USB ve işlemci çalışıyor. Yazılım açılışta takılıyor ya da kart yeniden başlıyor olabilir: kart düzenekte bir sıra kaymışsa jumper'lar EN ya da GND'ye değer.",
    yap: [
      "USB'yi çıkar ve kartın breadboard'daki yerini şemayla karşılaştır (sol üst pin b1'de olmalı).",
      "Kartı breadboard'dan çıkarıp USB'ye tek başına tak ve testi tekrarla.",
      "Yine olmazsa Yardım → Teknik kayıt'taki son satırlara bak: \"Brownout\" → güç sorunu; \"Guru Meditation\" ya da \"abort\" → işlemci ya da bellek arızası.",
    ],
    eylem: "test",
  },
};

// ------------------------------------------------------------------ port tanıma aracı

const USB_TANIM = [
  [(v) => v === 0x10c4, () => "Silicon Labs CP210x: Deneyap Kart ve 1A'nın USB çipi. Kart bilgisayarda görünüyor."],
  [(v, p) => v === 0x303a && p === 0x1001, () => "Espressif yerleşik USB (ESP32-S3 / C3): Deneyap Kart v2, 1A v2 ya da G. Kart bilgisayarda görünüyor."],
  [(v, p) => v === 0x303a && p === 0x0002, () => "Espressif yerleşik USB, yükleme modunda (ESP32-S2): Deneyap Mini ya da Mini v2. Kart bilgisayarda görünüyor."],
  [(v) => v === 0x303a, () => "Espressif yerleşik USB, program çalışıyor (ESP32-S2): Deneyap Mini ya da Mini v2. Kart bilgisayarda görünüyor."],
  [(v) => v === 0x1a86, () => "WCH CH340 / CH9102 USB çipi: klon bir kart ya da USB-TTL dönüştürücü olabilir."],
  [(v) => v === 0x0403 || v === 0x067b, () => "USB-seri dönüştürücü (FTDI / Prolific): bir Deneyap kartı değil."],
];

async function portlariGoster(kutu) {
  let port;
  if (!("serial" in navigator)) {
    kutu.innerHTML = `<p>Bu tarayıcı USB portlarını gösteremiyor. Google Chrome ya da Microsoft Edge ile açın.</p>`;
    return;
  }
  try {
    port = await navigator.serial.requestPort();
  } catch (e) {
    kutu.innerHTML = `<p>Port seçilmedi. Listede hiç port yoksa ya da sadece "Bluetooth" portları varsa bilgisayar kartı görmüyor demektir.</p>`;
    return;
  }
  const { usbVendorId: v, usbProductId: p } = port.getInfo();
  if (v === undefined) {
    kutu.innerHTML = `<p><b>Bu bir USB portu değil</b> (Bluetooth ya da bilgisayarın kendi portu). Kart bu listede yoksa bilgisayar kartı görmüyor.</p>`;
    return;
  }
  const kim = USB_TANIM.find(([f]) => f(v, p));
  const hex = (x) => x.toString(16).toUpperCase().padStart(4, "0");
  const deneyap = v === 0x10c4 || v === 0x303a;
  kutu.innerHTML = `<p><b>${kim ? kim[1]() : "Tanınmayan USB aygıtı."}</b> <span class="kod">(USB ${hex(v)}:${hex(p ?? 0)})</span></p>` +
    (deneyap ? `<button type="button" class="ana-buton kucuk" data-eylem="porttest">Bu kartla testi başlat</button>` : "");
  kutu.querySelector("[data-eylem=porttest]")?.addEventListener("click", () => D.testBaslat({ port }));
}

// ------------------------------------------------------------------ çizim

const deger = (x) => (typeof x === "function" ? x() : x);

function ciz() {
  const kutu = $("analiz-kutu");
  const d = AGAC[suanki];
  $("analiz-yol").innerHTML = yol.map((y, i) =>
    `<li><span class="analiz-yol-no">${i + 1}</span>${D.kacis(y.cevap)}</li>`).join("");
  $("analiz-yol").hidden = yol.length === 0;

  const geri = yol.length ? `<button type="button" class="metin-buton" data-eylem="geri">← Geri</button>` : "";
  const bastan = yol.length ? `<button type="button" class="metin-buton" data-eylem="bastan">Baştan başla</button>` : "";
  const arac = `<div class="analiz-arac">
      <button type="button" class="ikincil-buton kucuk" data-eylem="portlar">Bilgisayarın gördüğü portları göster</button>
      <div id="analiz-port-sonuc" class="analiz-port-sonuc"></div></div>`;

  if (!d.sonuc) {
    const sec = deger(d.secenekler);
    kutu.innerHTML = `<div class="analiz-soru">
        <div class="analiz-adim">Adım ${yol.length + 1}</div>
        <h3>${deger(d.soru)}</h3>
        ${d.aciklama ? `<div class="analiz-aciklama">${deger(d.aciklama)}</div>` : ""}
        ${d.ipucu ? uyar(deger(d.ipucu)) : ""}
        <div class="analiz-secenekler">${sec.map(([y], i) =>
          `<button type="button" class="secenek-buton" data-i="${i}">${D.kacis(y)}</button>`).join("")}</div>
        ${d.arac ? arac : ""}
        <div class="analiz-alt">${geri}${bastan}</div>
      </div>`;
    kutu.querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", () => {
      const [yazi, sonraki, f] = sec[+b.dataset.i];
      if (f) f();
      yol.push({ id: suanki, cevap: yazi, ctx: { ...ctx } });
      suanki = sonraki;
      ciz();
      kutu.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }));
  } else {
    const sinif = { ok: "ok", kontrol: "kontrol", bozuk: "bozuk" }[d.sonuc];
    const etiket = { ok: "Kart sağlam görünüyor", kontrol: "Kontrol et", bozuk: "Arıza bulundu" }[d.sonuc];
    const sec = deger(d.secenekler) || [];
    const eylem = d.eylem === "test" ? `<button type="button" class="ana-buton kucuk" data-eylem="test">Testi başlat</button>`
      : d.eylem === "zorla" ? `<button type="button" class="ana-buton kucuk" data-eylem="zorla">Test yazılımını zorla yükle ve test et</button>` : "";
    const kaydet = d.sonuc !== "ok" ? `<button type="button" class="ikincil-buton kucuk" data-eylem="kaydet">Listeye "bağlanmıyor" diye kaydet</button>` : "";
    kutu.innerHTML = `<div class="analiz-sonuc ${sinif}">
        <div class="analiz-karar"><span class="rozet ${sinif}">${etiket}</span><h3>${deger(d.baslik)}</h3></div>
        <dl class="analiz-tani">
          <div><dt>Arızalı olabilecek parça</dt><dd>${deger(d.parca)}</dd></div>
          <div><dt>Neden</dt><dd>${deger(d.neden)}</dd></div>
        </dl>
        <h4>Ne yapmalı</h4>
        <ol class="analiz-yap">${deger(d.yap).map((x) => `<li>${x}</li>`).join("")}</ol>
        ${d.arac ? arac : ""}
        <div class="butonlar">${eylem}${sec.map(([y], i) => `<button type="button" class="ikincil-buton kucuk" data-i="${i}">${D.kacis(y)}</button>`).join("")}${kaydet}</div>
        <p id="analiz-kayit" class="ipucu" hidden></p>
        <div class="analiz-alt">${geri}${bastan}</div>
      </div>`;
    kutu.querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", () => {
      const [yazi, sonraki, f] = sec[+b.dataset.i];
      if (f) f();
      yol.push({ id: suanki, cevap: yazi, ctx: { ...ctx } });
      suanki = sonraki;
      ciz();
    }));
  }

  kutu.querySelector("[data-eylem=geri]")?.addEventListener("click", () => {
    const y = yol.pop();
    suanki = y.id;
    ctx = { ...(yol.length ? yol[yol.length - 1].ctx : y.ctx) };
    if (!yol.length) ctx = { ...ctxBaslangic };
    ciz();
  });
  kutu.querySelector("[data-eylem=bastan]")?.addEventListener("click", () => teshisAc());
  kutu.querySelector("[data-eylem=portlar]")?.addEventListener("click", () => portlariGoster($("analiz-port-sonuc")));
  kutu.querySelector("[data-eylem=test]")?.addEventListener("click", () => D.testBaslat({}));
  kutu.querySelector("[data-eylem=zorla]")?.addEventListener("click", () => D.testBaslat({ zorla: true }));
  kutu.querySelector("[data-eylem=kaydet]")?.addEventListener("click", (ev) => {
    D.listeyeKaydet({ model: ctx.model, baslik: deger(d.baslik), parca: deger(d.parca), yol: yol.map((y) => y.cevap) });
    ev.target.disabled = true;
    const p = $("analiz-kayit");
    p.textContent = "Kart test listesine \"bağlanmıyor\" olarak kaydedildi.";
    p.hidden = false;
  });
}

let ctxBaslangic = {};

// Analizi açar. baslangic: hangi düğümden başlanacağı (uygulamadaki hataya göre),
// ipucu: { usb } bağlantı denemesinden bilinenler.
export function teshisAc(baslangic = "basla", ipucu = {}) {
  ctxBaslangic = { model: null, usb: null, ...ipucu };
  ctx = { ...ctxBaslangic };
  yol = [];
  suanki = AGAC[baslangic] ? baslangic : "basla";
  $("analiz").hidden = false;
  ciz();
  $("analiz").scrollIntoView({ behavior: "smooth", block: "start" });
}

export function teshisKur(bagimliliklar) {
  D = bagimliliklar;
  $("analiz-kapat").addEventListener("click", () => { $("analiz").hidden = true; });
}

export const _test = { AGAC, ctx: () => ctx, pinBul, olcum };
