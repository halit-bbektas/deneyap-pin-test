// Parca (bilesen) testleri: pin testinden sonra kartin ustundeki parcalari dener.
//
// Komut: B:<duzenek>:<test>[:<arg>]   (duzenek uymazsa hicbir seye dokunulmaz)
//   oto          cip, flash (boyut + tam okuma + yazma), PSRAM, sicaklik, Wi-Fi, IMU (modelde varsa)
//   guc          guc dayaniklilik testi: ~8 sn Wi-Fi en yuksek guc + islemci tam yuk (+ LED beyaz).
//                Besleme zayifsa kart "dusuk gerilim" ile yeniden baslar; uygulama bunu DPT;ACILIS'tan okur.
//   led:<r|g|b|0> RGB LED'i o renge ayarlar (0: kapat). Uygulama kullaniciya "goruyor musun" diye sorar.
//   but          BUT dugmesine basilmasini 15 sn bekler
//   mik          mikrofonu 4 sn dinler (Deneyap Kart); kullanici 1. saniyeden sonra el cirpar
// Cikti: DPT;BASLA / DPT;MODEL / DPT;BILESEN;<kod>;<OK|BOZUK|UYARI|BILGI>;<aciklama>;<deger> / DPT;BITTI
//
// Guvenlik: parca testleri test pinlerini surmez. LED ve IMU hatlari duzenekte baska pinlerle
// birlesik olabilir; o pinler bu sirada giriste bekler ve LED zayif surusle yakilir.

#include <WiFi.h>
#include "esp_partition.h"
#include "esp_ota_ops.h"
#include "esp_image_format.h"
#include "esp_rom_crc.h"
#include "esp_heap_caps.h"
#ifdef DPT_DENEME
#include "esp_private/system_internal.h"
#endif
#if CONFIG_IDF_TARGET_ESP32
#include <ESP_I2S.h>
#endif

// ---------------------------------------------------------------- model profili

enum LedTuru { LED_YOK, LED_WS, LED_AYRIK, LED_KART };

struct Profil {
  bool imu;             // dahili LSM6DSM
  bool mik;             // dahili MP34DT05 (sadece Deneyap Kart)
  LedTuru led;
  int8_t ledR, ledG, ledB;   // LED_AYRIK / LED_KART icin renk hatlari
  uint8_t flashMB;      // beklenen flash
  uint8_t psramMB;      // beklenen PSRAM (0: yok)
  bool psramTest;       // bu derlemede PSRAM test edilebilir mi
};

Profil p;                         // gecerli modelin profili (profilAyarla doldurur)

void profilAyarla() {
  p = {false, false, LED_YOK, -1, -1, -1, 4, 0, false};
  String m = modelAdi;
  if (m == "Deneyap Kart")            { p.imu = true; p.mik = true; p.led = LED_KART; p.ledR = 3; p.ledG = 1; p.ledB = 4; p.psramMB = 8; p.psramTest = true; }
  else if (m == "Deneyap Kart 1A")    { p.led = LED_WS; p.psramMB = 8; p.psramTest = true; }
  else if (m == "Deneyap Kart v2")    { p.imu = true; p.led = LED_WS; p.flashMB = 8; p.psramMB = 8; }
  else if (m == "Deneyap Kart 1A v2") { p.led = LED_WS; p.psramMB = 8; }
  else if (m == "Deneyap Mini")       { p.led = LED_AYRIK; p.ledR = 34; p.ledG = 33; p.ledB = 35; }
  else if (m == "Deneyap Mini v2")    { p.led = LED_WS; p.psramMB = 2; p.psramTest = true; }
  else if (m == "Deneyap Kart G")     { p.led = LED_WS; }
}

// Alanlar ';' ile ayrildigi icin metinlerdeki ';' virgule cevrilir.
void bilesenYaz(const char* kod, const char* durum, const char* aciklama, const String& deger) {
  String a = aciklama, d = deger;
  a.replace(";", ","); d.replace(";", ",");
  Serial.printf("DPT;BILESEN;%s;%s;%s;%s\n", kod, durum, a.c_str(), d.c_str());
}

// ---------------------------------------------------------------- otomatik testler

void cipTesti() {
  char s[96];
  int rev = ESP.getChipRevision();             // yeni IDF: ana*100 + ara (300 = v3.0)
  if (rev < 100) rev *= 100;
  snprintf(s, sizeof(s), "%s rev %d.%d, %d cekirdek, %d MHz", ESP.getChipModel(), rev / 100, rev % 100,
           ESP.getChipCores(), ESP.getCpuFreqMHz());
  bilesenYaz("CIP", "OK", "Islemci calisiyor, test yazilimi yuklendi ve calisti", s);
}

void flashTesti() {
  uint32_t b = 0;
  if (esp_flash_get_physical_size(NULL, &b) != ESP_OK || b == 0) {
    bilesenYaz("FLASH", "BOZUK", "Flash boyutu okunamadi", "");
    return;
  }
  uint32_t mb = b / (1024 * 1024);
  String d = String(mb) + " MB";
  if (mb == p.flashMB) bilesenYaz("FLASH", "OK", "Flash beklenen boyutta, test yazilimi buradan calisiyor", d);
  else bilesenYaz("FLASH", "UYARI", "Flash boyutu bu model icin beklenenden farkli", d + " (beklenen " + String(p.flashMB) + " MB)");
}

// Flash'in tamami: (1) calisan programin SHA-256 saglama toplami dogrulanir, (2) flash bastan sona iki kez
// okunup iki okumanin ayni ciktigi kontrol edilir, (3) kullanilmayan ikinci program bolumunun (app1/ota_1)
// son 4 KB'lik sektorune desen yazilip geri okunur ve sektor yeniden silinir. Calisan programa dokunulmaz.
void flashTamTesti() {
  uint32_t boyut = 0;
  if (esp_flash_get_size(NULL, &boyut) != ESP_OK || boyut == 0) return;   // FLASH satiri zaten bozuk dedi
  const size_t PARCA = 4096;
  uint8_t* t = (uint8_t*)heap_caps_malloc(PARCA, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  if (!t) { bilesenYaz("FLASH_TAM", "UYARI", "Flash testi icin bellek ayrilamadi", ""); return; }
  char d[120];

  // 1) program dogrulama
  const esp_partition_t* calisan = esp_ota_get_running_partition();
  bool programOk = false;
  uint32_t programBoyut = 0;
  if (calisan) {
    esp_partition_pos_t konum = {calisan->address, calisan->size};
    esp_image_metadata_t md = {};
    programOk = esp_image_verify(ESP_IMAGE_VERIFY_SILENT, &konum, &md) == ESP_OK;
    programBoyut = md.image_len;
  }

  // 2) tam okuma x2
  uint32_t crc[2] = {0, 0};
  int okumaHata = 0;
  uint32_t t0 = millis();
  for (int tur = 0; tur < 2; tur++) {
    for (uint32_t a = 0; a < boyut; a += PARCA) {
      if (esp_flash_read(NULL, t, a, PARCA) != ESP_OK) okumaHata++;
      else crc[tur] = esp_rom_crc32_le(crc[tur], t, PARCA);
      if ((a & 0x3FFFF) == 0) vTaskDelay(1);            // tek cekirdekli kartlarda bekci zamanlayicisi icin
    }
  }
  uint32_t sure = millis() - t0;

  // 3) yazma: app1'in son sektoru (calisan bolum degilse)
  const esp_partition_t* bos = esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_OTA_1, NULL);
  int yazmaHata = -1;                                    // -1: denenmedi
  if (bos && calisan && bos->address != calisan->address && bos->size >= PARCA) {
    uint32_t off = bos->size - PARCA;
    yazmaHata = 0;
    if (esp_partition_erase_range(bos, off, PARCA) != ESP_OK) yazmaHata = 9999;
    else {
      for (int tur = 0; tur < 2 && yazmaHata == 0; tur++) {
        for (size_t i = 0; i < PARCA; i++) t[i] = (uint8_t)((i * 37 + 11) ^ (tur ? 0xFF : 0x00));
        if (tur) esp_partition_erase_range(bos, off, PARCA);
        if (esp_partition_write(bos, off, t, PARCA) != ESP_OK) { yazmaHata = 9999; break; }
        memset(t, 0, PARCA);
        if (esp_partition_read(bos, off, t, PARCA) != ESP_OK) { yazmaHata = 9999; break; }
        for (size_t i = 0; i < PARCA; i++) if (t[i] != (uint8_t)((i * 37 + 11) ^ (tur ? 0xFF : 0x00))) yazmaHata++;
      }
      esp_partition_erase_range(bos, off, PARCA);        // sektoru bos (0xFF) birak
    }
  }
  free(t);

  snprintf(d, sizeof(d), "%lu MB 2 kez okundu (%lu ms), program %lu KB, yazma %s",
           (unsigned long)(boyut >> 20), (unsigned long)sure, (unsigned long)(programBoyut / 1024),
           yazmaHata < 0 ? "denenmedi" : yazmaHata == 0 ? "tamam" : "hatali");
  if (!programOk) bilesenYaz("FLASH_TAM", "BOZUK", "Flash'taki programin saglama toplami tutmuyor (flash hatali okuyor)", d);
  else if (okumaHata || crc[0] != crc[1]) bilesenYaz("FLASH_TAM", "BOZUK", "Flash iki okumada farkli veri verdi (flash cipi ya da baglantisi zayif)", d);
  else if (yazmaHata > 0) bilesenYaz("FLASH_TAM", "BOZUK", "Flash'a yazilan veri geri dogru okunmadi", d);
  else bilesenYaz("FLASH_TAM", "OK", "Flash'in tamami okundu, program dogrulandi, yazma calisiyor", d);
}

void psramTesti() {
  if (p.psramMB == 0) return;
  if (!p.psramTest) {
    bilesenYaz("PSRAM", "BILGI", "Bu kartin PSRAM'i bu surumde test edilmiyor", String(p.psramMB) + " MB");
    return;
  }
  if (!psramFound()) {
    bilesenYaz("PSRAM", "BOZUK", "PSRAM bulunamadi (PSRAM cipi ya da lehimi arizali olabilir)", "0 MB");
    return;
  }
  size_t boyut = ESP.getMaxAllocPsram();
  if (boyut > 4u * 1024 * 1024) boyut = 4u * 1024 * 1024;
  boyut &= ~(size_t)3;
  uint32_t* m = (uint32_t*)ps_malloc(boyut);
  if (!m) { bilesenYaz("PSRAM", "BOZUK", "PSRAM'den bellek alinamadi", String(boyut / 1024) + " KB"); return; }
  size_t n = boyut / 4, hata = 0;
  for (int tur = 0; tur < 2; tur++) {          // adres desenli yaz/oku, sonra tersiyle tekrar
    uint32_t x = tur ? 0xFFFFFFFFu : 0;
    for (size_t i = 0; i < n; i++) m[i] = ((uint32_t)i * 2654435761u) ^ x;
    for (size_t i = 0; i < n; i++) if (m[i] != (((uint32_t)i * 2654435761u) ^ x)) hata++;
  }
  free(m);
  String d = String(boyut / 1024) + " KB denendi, " + String(ESP.getPsramSize() / 1024) + " KB gorunuyor";
  if (hata == 0) bilesenYaz("PSRAM", "OK", "PSRAM yazma/okuma testi gecti", d);
  else bilesenYaz("PSRAM", "BOZUK", "PSRAM'de hatali bellek hucreleri var", d + ", " + String(hata) + " hata");
}

void sicaklikTesti() {
#if CONFIG_IDF_TARGET_ESP32S2 || CONFIG_IDF_TARGET_ESP32S3 || CONFIG_IDF_TARGET_ESP32C3
  float t = temperatureRead();
  String d = String(t, 1) + " C";
  if (t > 5 && t < 85) bilesenYaz("SICAKLIK", "OK", "Dahili sicaklik olcer calisiyor", d);
  else bilesenYaz("SICAKLIK", "UYARI", "Dahili sicaklik olcer olagan disi deger verdi", d);
#endif
}

void wifiTesti() {
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  delay(100);
  int n = WiFi.scanNetworks(false, true);
  int enIyi = -127;
  for (int i = 0; i < n; i++) if (WiFi.RSSI(i) > enIyi) enIyi = WiFi.RSSI(i);
  WiFi.scanDelete();
  WiFi.mode(WIFI_OFF);
  if (n < 0) { bilesenYaz("WIFI", "BOZUK", "Wi-Fi taramasi baslatilamadi", String(n)); return; }
  String d = String(n) + " ag, en guclu " + String(enIyi) + " dBm";
  if (n == 0) bilesenYaz("WIFI", "UYARI", "Hic ag bulunamadi", "0 ag");
  else if (enIyi < -80) bilesenYaz("WIFI", "UYARI", "Aglar cok zayif gorunuyor", d);
  else bilesenYaz("WIFI", "OK", "Wi-Fi ve anten calisiyor", d);
}

#if CONFIG_IDF_TARGET_ESP32 || CONFIG_IDF_TARGET_ESP32S3
// ---------------------------------------------------------------- IMU (LSM6DSM)

uint8_t imuAdres = 0;

bool imuYazReg(uint8_t r, uint8_t v) {
  Wire.beginTransmission(imuAdres); Wire.write(r); Wire.write(v);
  return Wire.endTransmission() == 0;
}
bool imuOkuReg(uint8_t r, uint8_t* b, uint8_t n) {
  Wire.beginTransmission(imuAdres); Wire.write(r);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(imuAdres, n) != n) return false;
  for (int i = 0; i < n; i++) b[i] = Wire.read();
  return true;
}
// 5 ornegin ortalamasi; bit: STATUS_REG'deki "veri hazir" biti (0: ivme, 1: jiroskop)
bool imuOrtalama(uint8_t reg, uint8_t bit, float o[3], int adet) {
  long t[3] = {0, 0, 0};
  uint8_t b[6], s;
  for (int k = 0; k <= adet; k++) {
    uint32_t t0 = millis();
    do { if (!imuOkuReg(0x1E, &s, 1)) return false; } while (!(s & (1 << bit)) && millis() - t0 < 200);
    if (!(s & (1 << bit))) return false;
    if (!imuOkuReg(reg, b, 6)) return false;
    if (k == 0) continue;                       // ilk ornek atilir
    for (int a = 0; a < 3; a++) t[a] += (int16_t)(b[2 * a] | (b[2 * a + 1] << 8));
  }
  for (int a = 0; a < 3; a++) o[a] = (float)t[a] / adet;
  return true;
}

void imuTesti() {
  Wire.begin(PIN_SDA, PIN_SCL, 100000);
  imuAdres = 0;
  for (uint8_t a = 0x6A; a <= 0x6B && !imuAdres; a++) {
    imuAdres = a;
    uint8_t w = 0;
    if (!imuOkuReg(0x0F, &w, 1) || w == 0x00 || w == 0xFF) imuAdres = 0;
  }
  if (!imuAdres) {
    bilesenYaz("IMU", "BOZUK", "Hareket sensoru cevap vermiyor", "");
    Wire.end(); i2cKurtar(); return;
  }
  uint8_t kim = 0; imuOkuReg(0x0F, &kim, 1);
  char d[120];

  // 1) Duragan olcum: +-2 g (0.061 mg/LSB), 250 dps (8.75 mdps/LSB), 104 Hz
  imuYazReg(0x12, 0x01); delay(20);            // yazilim sifirlama
  imuYazReg(0x12, 0x44);                       // BDU + adres artisi
  imuYazReg(0x10, 0x40); imuYazReg(0x11, 0x40);
  delay(150);
  float a[3], g[3];
  bool okA = imuOrtalama(0x28, 0, a, 10), okG = imuOrtalama(0x22, 1, g, 10);
  float ax = a[0] * 0.061f, ay = a[1] * 0.061f, az = a[2] * 0.061f;
  float buyukluk = sqrtf(ax * ax + ay * ay + az * az);
  float gx = g[0] * 0.00875f, gy = g[1] * 0.00875f, gz = g[2] * 0.00875f;
  float gmax = fmaxf(fabsf(gx), fmaxf(fabsf(gy), fabsf(gz)));
  snprintf(d, sizeof(d), "WHO_AM_I 0x%02X, adres 0x%02X, ivme %.0f mg, jiroskop %.1f dps", kim, imuAdres, buyukluk, gmax);
  if (!okA || !okG) bilesenYaz("IMU_OLCUM", "BOZUK", "Sensor veri uretmiyor", d);
  else if (buyukluk < 800 || buyukluk > 1200) bilesenYaz("IMU_OLCUM", "BOZUK", "Ivmeolcer yercekimini dogru olcmuyor (duragan kartta ~1000 mg olmali)", d);
  else if (gmax > 20) bilesenYaz("IMU_OLCUM", "UYARI", "Jiroskop duragan kartta donus olcuyor (kart hareket ettiyse tekrar deneyin)", d);
  else bilesenYaz("IMU_OLCUM", "OK", "Ivmeolcer ve jiroskop olcum yapiyor", d);

  // 2) Ivmeolcer oz-testi (LSM6DSM veri sayfasi: 52 Hz, +-2 g; fark 90..1700 mg)
  float n0[3], s0[3];
  imuYazReg(0x11, 0x00); imuYazReg(0x10, 0x30); delay(100);
  bool ok1 = imuOrtalama(0x28, 0, n0, 5);
  imuYazReg(0x14, 0x01); delay(100);
  bool ok2 = imuOrtalama(0x28, 0, s0, 5);
  imuYazReg(0x14, 0x00); imuYazReg(0x10, 0x00);
  bool gecti = ok1 && ok2;
  float fark[3];
  for (int k = 0; k < 3; k++) { fark[k] = fabsf(s0[k] - n0[k]) * 0.061f; if (fark[k] < 90 || fark[k] > 1700) gecti = false; }
  snprintf(d, sizeof(d), "X %.0f, Y %.0f, Z %.0f mg (90-1700)", fark[0], fark[1], fark[2]);
  bilesenYaz("IMU_IVME_OZTEST", gecti ? "OK" : "BOZUK",
             gecti ? "Ivmeolcer oz-testi gecti" : "Ivmeolcer oz-testi gecmedi (sensor ici arizali)", d);

  // 3) Jiroskop oz-testi (208 Hz, 2000 dps, 70 mdps/LSB; fark 150..700 dps)
  imuYazReg(0x10, 0x00); imuYazReg(0x11, 0x5C); delay(150);
  ok1 = imuOrtalama(0x22, 1, n0, 5);
  imuYazReg(0x14, 0x04); delay(100);
  ok2 = imuOrtalama(0x22, 1, s0, 5);
  imuYazReg(0x14, 0x00); imuYazReg(0x11, 0x00);
  gecti = ok1 && ok2;
  for (int k = 0; k < 3; k++) { fark[k] = fabsf(s0[k] - n0[k]) * 0.070f; if (fark[k] < 150 || fark[k] > 700) gecti = false; }
  snprintf(d, sizeof(d), "X %.0f, Y %.0f, Z %.0f dps (150-700)", fark[0], fark[1], fark[2]);
  bilesenYaz("IMU_JIRO_OZTEST", gecti ? "OK" : "BOZUK",
             gecti ? "Jiroskop oz-testi gecti" : "Jiroskop oz-testi gecmedi (sensor ici arizali)", d);

  imuYazReg(0x12, 0x01); delay(20);            // sensoru varsayilan (kapali) duruma dondur
  Wire.end();
  i2cKurtar();
}
#endif

void otoTestler() {
  cipTesti();
  flashTesti();
  flashTamTesti();
  psramTesti();
  sicaklikTesti();
#if CONFIG_IDF_TARGET_ESP32 || CONFIG_IDF_TARGET_ESP32S3
  if (p.imu) imuTesti();
#endif
  wifiTesti();
}

// ---------------------------------------------------------------- guc dayaniklilik testi
// 3,3 V regulatoru zayif, USB kablosu ince ya da USB girisi yetersizse gerilim en cok Wi-Fi acilirken
// (RF kalibrasyonu) ve yayin yaparken duser. Test bu durumu ~8 sn boyunca tekrar tekrar olusturur:
// Wi-Fi her turda yeniden acilir, en yuksek guc ile tarama yapilir, iki cekirdek de tam yukte calisir.
// Gerilim kartin dusuk gerilim esiginin altina inerse kart kendini sifirlar (kalici zarar vermez);
// yeniden acilinca DPT;ACILIS satiri DUSUK_GERILIM der. Kart dayanirsa GUC;OK yazilir.

volatile bool yukCalissin = false;
volatile bool yukBitti = true;
#ifdef DPT_DENEME
#ifdef DPT_DENEME_GUCDUS
bool denemeGucDus = true;          // deneme: guc testi her seferinde dusuk gerilimle sifirlanir
#else
bool denemeGucDus = false;         // deneme: test ortasinda dusuk gerilim sifirlamasi taklit edilir
#endif
#endif

void yukGorevi(void*) {
  volatile uint32_t x = 1;
  while (yukCalissin) {
    uint32_t t0 = millis();
    while (millis() - t0 < 20) for (int i = 0; i < 2000; i++) x = x * 1664525u + 1013904223u;
    vTaskDelay(1);                 // bosta gorevi calissin (bekci zamanlayicisi)
  }
  yukBitti = true;
  vTaskDelete(NULL);
}

void gucTesti() {
  const uint32_t SURE = 8000;
  bool ledVar = p.led == LED_WS && ledPin >= 0;
  if (ledVar) rgbLedWrite(ledPin, 255, 255, 255);
  yukCalissin = true;
  yukBitti = false;
  if (xTaskCreatePinnedToCore(yukGorevi, "dpt_yuk", 2048, NULL, 1, NULL, 0) != pdPASS) yukBitti = true;
  uint32_t t0 = millis();
  int tur = 0, enCokAg = -1;
  volatile uint32_t x = 7;
  while (millis() - t0 < SURE) {
    WiFi.mode(WIFI_STA);
    WiFi.setTxPower(WIFI_POWER_19_5dBm);
    WiFi.scanNetworks(true, true);                 // arka planda tarama
    uint32_t t1 = millis();
    int16_t n;
    while ((n = WiFi.scanComplete()) == WIFI_SCAN_RUNNING && millis() - t1 < 5000) {
      uint32_t t2 = millis();
      while (millis() - t2 < 15) for (int i = 0; i < 2000; i++) x = x * 1103515245u + 12345u;
      vTaskDelay(1);
#ifdef DPT_DENEME
      if (denemeGucDus && millis() - t0 > 2000) {
        Serial.println("DENEME: dusuk gerilim sifirlamasi taklit ediliyor");
        Serial.flush();
        esp_reset_reason_set_hint(ESP_RST_BROWNOUT);
        esp_restart();
      }
#endif
    }
    if (n > enCokAg) enCokAg = n;
    WiFi.scanDelete();
    WiFi.mode(WIFI_OFF);
    tur++;
    delay(30);
  }
  yukCalissin = false;
  for (int i = 0; i < 50 && !yukBitti; i++) delay(5);
  if (ledVar) rgbLedWrite(ledPin, 0, 0, 0);
  char d[80];
  snprintf(d, sizeof(d), "%lu sn, %d tur Wi-Fi acma + tarama, en cok %d ag",
           (unsigned long)((millis() - t0) / 1000), tur, enCokAg);
  if (tur == 0) bilesenYaz("GUC", "UYARI", "Wi-Fi acilamadigi icin yuk olusturulamadi", d);
  else bilesenYaz("GUC", "OK", "Kart yuk altinda yeniden baslamadi, besleme yeterli", d);
}

#ifdef DPT_DENEME
// Yalniz deneme derlemesinde: uygulamanin dusuk gerilim / cokme tanilarini gercek ariza olmadan denemek icin.
bool denemeKomut(String k) {
  if (k == "X:dusuk") { esp_reset_reason_set_hint(ESP_RST_BROWNOUT); esp_restart(); }
  if (k == "X:cok") { Serial.println("DENEME: cokme"); Serial.flush(); abort(); }
  if (k == "X:gucdus") { denemeGucDus = true; Serial.println("DENEME: guc testi 2. saniyede dusecek"); return true; }
  if (k == "X:normal") { denemeGucDus = false; Serial.println("DENEME: normal"); return true; }
  return false;
}
#endif

// ---------------------------------------------------------------- LED

int8_t yanipPin = -1;             // yanip sonen ayrik LED hatti (kutup bilinmedigi icin yanip soner)
uint32_t yanipZaman = 0;
bool yanipDurum = false;

void ledDurdur() {
  if (yanipPin >= 0) {
    pinMode(yanipPin, INPUT);
#if CONFIG_IDF_TARGET_ESP32 || CONFIG_IDF_TARGET_ESP32S3
    if (yanipPin == PIN_SDA) i2cKurtar();
#endif
  }
  yanipPin = -1;
}

void ledYanipGuncelle() {
  if (yanipPin < 0 || millis() - yanipZaman < 300) return;
  yanipZaman = millis();
  yanipDurum = !yanipDurum;
  digitalWrite(yanipPin, yanipDurum ? HIGH : LOW);
}

void ledTesti(char renk) {
  ledDurdur();
  if (p.led == LED_WS) {
    uint8_t r = renk == 'r' ? 60 : 0, g = renk == 'g' ? 60 : 0, b = renk == 'b' ? 60 : 0;
    rgbLedWrite(ledPin, r, g, b);
    bilesenYaz("LED", "BILGI", "Adreslenebilir RGB LED ayarlandi", String(renk));
    return;
  }
  if (renk == '0') { bilesenYaz("LED", "BILGI", "LED kapatildi", "0"); return; }
  int8_t hat = renk == 'r' ? p.ledR : renk == 'g' ? p.ledG : p.ledB;
  if (p.led == LED_KART && renk == 'r') {      // RX hatti: uygulama sifir baytlar gonderir, kirmizi yanar
    bilesenYaz("LED", "BILGI", "Kirmizi LED RX hattinda; uygulama veri gondererek yakar", "UYGULAMA");
    return;
  }
  if (p.led == LED_KART && renk == 'g') {      // TX hatti: kart sifir baytlar gonderir, yesil yanar
    bilesenYaz("LED", "BILGI", "Yesil LED TX hattinda; kart 4 sn veri gonderecek", "KART");
    Serial.println("DPT;BITTI");
    Serial.flush();
    uint8_t sifir[64] = {0};
    uint32_t t0 = millis();
    while (millis() - t0 < 4000) Serial.write(sifir, sizeof(sifir));
    Serial.flush();
    Serial.println();
    return;                                    // BITTI zaten yazildi
  }
  if (hat < 0 || p.led == LED_YOK) { bilesenYaz("LED", "BILGI", "Bu modelde test edilecek LED yok", ""); return; }
  yanipPin = hat;
  zayifCikis(hat, OUTPUT);
  yanipZaman = 0;
  bilesenYaz("LED", "BILGI", "LED hatti yanip sonuyor", String(renk));
}

// ---------------------------------------------------------------- BUT

void butonTesti() {
  pinMode(PIN_BUTON, INPUT_PULLUP);
  uint32_t t0 = millis();
  bool basildi = false;
  while (millis() - t0 < 15000) {
    if (digitalRead(PIN_BUTON) == LOW) {
      delay(30);
      if (digitalRead(PIN_BUTON) == LOW) { basildi = true; break; }
    }
    delay(5);
  }
  if (!basildi) { bilesenYaz("BUT", "BOZUK", "15 saniyede dugmeye basilmadi ya da dugme algilanmadi", ""); return; }
  uint32_t t1 = millis();
  while (digitalRead(PIN_BUTON) == LOW && millis() - t1 < 5000) delay(5);
  if (digitalRead(PIN_BUTON) == LOW) bilesenYaz("BUT", "BOZUK", "Dugme basili kaliyor (birakilinca HIGH olmadi)", "");
  else bilesenYaz("BUT", "OK", "Dugme basma ve birakma algilandi", String(millis() - t1) + " ms basili");
}

// ---------------------------------------------------------------- mikrofon (Deneyap Kart)

#if CONFIG_IDF_TARGET_ESP32
void mikrofonTesti() {
  I2SClass i2s;
  i2s.setPinsPdmRx(13, 12);                    // MICC: saat, MICD: veri (Deneyap_Mikrofon ile ayni)
  if (!i2s.begin(I2S_MODE_PDM_RX, 16000, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO)) {
    bilesenYaz("MIK", "BOZUK", "Mikrofon arayuzu baslatilamadi", "");
    return;
  }
  // Mikrofon acildiktan sonra ~1 sn kendi kendine oturur (cikis buyuk bir degerden yavasca sifira kayar;
  // Deneyap Kart'ta olculdu). Bu sure atlanir ve yavas kayma DC engelleyici suzgecle (~13 Hz) temizlenir.
  // Sessizlik seviyesi pencerelerin ortancasidir; el cirpma en yuksek pencerenin bunu belirgin asmasidir.
  const uint32_t OTURMA = 1000, DINLEME = 4000;
  int16_t tampon[800];                          // 50 ms
  float rmsler[100];
  int adet = 0;
  float x1 = 0, y1 = 0;
  int16_t ilk = 0; bool ayni = true; bool ilkVar = false;
  uint32_t t0 = millis();
  bool hazirYazildi = false;
  while (millis() - t0 < OTURMA + DINLEME) {
    size_t n = i2s.readBytes((char*)tampon, sizeof(tampon)) / 2;
    if (n == 0) continue;
    double e = 0;
    for (size_t i = 0; i < n; i++) {
      float x = tampon[i];
      float y = x - x1 + 0.995f * y1;
      x1 = x; y1 = y;
      e += (double)y * y;
      if (!ilkVar) { ilk = tampon[i]; ilkVar = true; } else if (tampon[i] != ilk) ayni = false;
    }
    float rms = sqrt(e / n);
#ifdef DPT_DENEME
    Serial.printf("MIKP %lu %.1f\n", (unsigned long)(millis() - t0), rms);
#endif
    if (millis() - t0 < OTURMA) continue;
    if (!hazirYazildi) { Serial.println("DPT;MIK_HAZIR"); hazirYazildi = true; }   // uygulama "simdi el cirpin" der
    if (adet < 100) rmsler[adet++] = rms;
  }
  i2s.end();
  pinMode(12, INPUT); pinMode(13, INPUT);
  float sirali[100];
  memcpy(sirali, rmsler, sizeof(float) * adet);
  for (int i = 1; i < adet; i++) { float v = sirali[i]; int j = i - 1; while (j >= 0 && sirali[j] > v) { sirali[j + 1] = sirali[j]; j--; } sirali[j + 1] = v; }
  float sessiz = adet ? sirali[adet / 2] : 0, enCok = adet ? sirali[adet - 1] : 0;
  char d[80];
  snprintf(d, sizeof(d), "sessiz %.0f, en yuksek %.0f, oran %.1f", sessiz, enCok, sessiz > 0 ? enCok / sessiz : 0);
  if (ayni || adet == 0 || enCok < 0.5f) bilesenYaz("MIK", "BOZUK", "Mikrofondan veri gelmiyor (hep ayni deger)", d);
  else if (sessiz > 1000) bilesenYaz("MIK", "UYARI", "Mikrofondan surekli yuksek gurultu geliyor (veri hatti kopuk olabilir)", d);
  // Olculen (Deneyap Kart, oda): elektriksel sessizlik ~2, odadaki konusma/tikirti 25-60. Yakindan el cirpma
  // bunun cok ustundedir; bu yuzden en az 150 ve sessizligin 8 kati aranir.
  else if (enCok < sessiz * 8 || enCok < 150) {
    if (sessiz > 15) bilesenYaz("MIK", "UYARI", "Mikrofon ortam sesini duyuyor ama ortam gurultulu, el cirpma ayirt edilemedi", d);
    else bilesenYaz("MIK", "UYARI", "Mikrofon calisiyor ama el cirpma sesi duyulmadi", d);
  }
  else bilesenYaz("MIK", "OK", "Mikrofon sesi duyuyor", d);
}
#endif

// ---------------------------------------------------------------- komut

void bilesenKomut(String k) {        // k: "B:<duzenek>:<test>[:<arg>]"
  int a = k.indexOf(':', 2);
  String duz = a > 0 ? k.substring(2, a) : k.substring(2);
  duz.toLowerCase();
  if (duz != DUZENEK) { uyumsuzYaz(duz); return; }
  String test = a > 0 ? k.substring(a + 1) : "";
  String arg = "";
  int b = test.indexOf(':');
  if (b > 0) { arg = test.substring(b + 1); test = test.substring(0, b); }
  test.toLowerCase(); arg.toLowerCase();

  if (test != "led") ledDurdur();
  modelBelirle();
  profilAyarla();
  hepsiniBirak();
  baslikYaz();
  if (test == "oto") otoTestler();
  else if (test == "led") { ledTesti(arg.length() ? arg[0] : '0'); if (p.led == LED_KART && arg == "g") return; }
  else if (test == "but") butonTesti();
  else if (test == "guc") gucTesti();
#if CONFIG_IDF_TARGET_ESP32
  else if (test == "mik" && p.mik) mikrofonTesti();
#endif
  else bilesenYaz("KOMUT", "BILGI", "Bu model icin boyle bir test yok", test);
  Serial.println("DPT;BITTI");
}
