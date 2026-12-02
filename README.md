# Barkod Kontrol

Ürün barkodunu okutup sabit Excel ürün listesiyle eşleştiren web uygulaması. Kendi hostinginize yüklenir;
siteye giren kişi **sadece adını yazıp** okutmaya başlar. **2–3 kişi aynı anda** okutabilir, herkesin okuttuğu
birkaç saniye içinde diğer ekranlara ve Excel çıktısına yansır. Telefonda ve bilgisayarda çalışır.

## Nasıl çalışır?

1. **Ürün listesi** – sitedeki `data/urun-listesi.xlsx` kullanılır; kendi Excel’inizi *Ayarlar → Excel Yükle* ile yükleyebilirsiniz.
2. **Adınızı yazın** – siteye ilk girişte bir kez sorulur; okuttuğunuz her üründe bu isim görünür.
3. **Barkod okutun** – telefon kamerası, bilgisayar kamerası, USB / el barkod okuyucu veya elle giriş.
   - Listede varsa: yeşil **EŞLEŞİYOR ✓**, ürün adı, bip sesi ve titreşim.
   - 12 haneli UPC barkodlar (ör. Ocean ürünleri) 13 haneli `0…` okumasıyla da eşleşir.
4. **Eşleşme yoksa** – kırmızı **EŞLEŞME YOK** paneli açılır, ürün adıyla aranır. Bulunan ürüne dokunup onaylayınca
   barkod o ürünün **Yeni Barkod** sütununa eklenir; ekipteki herkeste hemen eşleşir.
5. **İsimle de bulunamazsa** – **Bulunamadı** işaretlenir, ürün adı + barkod girilerek **Yeni Ürün** eklenir.

## Stok sayımı

**Sayım** sekmesinde ürün bulunur ve yanına stok adedi yazılır:

1. Barkodu okutun (el okuyucu veya telefon kamerası) ya da ürün adını yazıp Enter’a basın / listeden seçin.
2. Ürün kartı açılır, imleç **Stok adedi** kutusuna gelir. Adedi yazıp **Enter** (veya Kaydet).
3. İmleç tekrar barkod kutusuna döner; sıradaki ürünü okutun.

- Aynı ürün birden fazla kez sayılabilir (farklı raflar / paletler): her sayım ayrı **giriş** olarak saklanır ve
  ürünün **Stok Adedi girişlerin toplamıdır**. Kartın üstünde toplam ve tüm girişler (adet, palet / koli, kişi, tarih)
  görünür; yanlış bir giriş çöp kutusuyla tek başına silinir. *(Önceki sürümde girilmiş sayımlar olduğu gibi kalır.)*
- Adedin altında isteğe bağlı **Palet adedi**, **Koli adedi** ve **Koli içi adet** alanları vardır (Tab ile geçilir).
  Palet yazmadan sadece koli adedi ve koli içi adet girilebilir; palet yazılırsa koli alanı *bir paletteki koli adedi*
  olur. Kayıtlarda palet yazılmadıysa palet gösterilmez (ör. *10 koli · 5 adet/koli*).
- Excel’de ürün başına toplamlar yazılır: *Palet Adedi* (toplam palet), *Koli Adedi* (toplam koli: paletli
  girişlerde palet × koli), *Koli İçi Adet* (girişlerde farklıysa *5 / 10*).
- Adet yazmadan başka bir barkod okutulursa o ürüne geçilir; `Esc` / Vazgeç ile kart kapanır.
- Ondalık adet yazılabilir (ör. `7,5`).
- *Son sayılanlar* listesinden bir ürüne tıklayarak adedi düzeltebilir, çöp kutusu ile sayımı silebilirsiniz.
- Sayımlar ekipteki herkese anında yansır; *Ürünler* tablosunda **Stok Adedi** sütunu da vardır.
- Excel çıktısında ana listeye **Stok Adedi** sütunu eklenir ve sayılan adet yazılır
  (*Yeni Ürünler* sayfasındaki ürünler sayıldıysa orada da **Stok Adedi** sütunu bulunur).

## Ürün düzenleme

*Ürünler* sekmesinde ürüne tıklayın → **Ürünü Düzenle**. Excel’deki tüm sütunlar (stok kodu, barkod, marka, ürün adı,
kategori, miktar, birim, diğer kodlar…) düzenlenebilir.

- Değişiklikler ekipteki herkese yansır; düzenlenen barkod hemen eşleşir, ürün adı aramada yeni haliyle bulunur.
- Düzenlenen ürünler *Ürünler* tablosunda ✎ işaretiyle görünür; **Düzenlenenler** filtresiyle listelenir.
- **Orijinal değerlere dön** üründeki düzenlemeleri geri alır.
- Excel çıktısında yeni değerler ürünün satırına yazılır ve ayrı **Düzenlenenler** sayfasında her değişiklik
  *Satıcı Stok Kodu, Ürün Adı, Alan, Eski Değer, Yeni Değer, Düzenleyen, Tarih* olarak listelenir.

Barkodların yanındaki kopyala simgesi (Tara sonucu, Sayım kartı, son sayılanlar, ürün detayı) barkodu panoya kopyalar.

## Hostinge yükleme

Gereken: **PHP** destekli bir hosting (cPanel / Plesk vb. paylaşımlı hostinglerin hepsinde vardır) ve **SSL (https)**.
Telefon kamerası yalnızca `https://` adreslerde açılır; hostinginizin ücretsiz SSL’ini (Let’s Encrypt) açın. Veritabanı gerekmez.

1. Arşivdeki **tüm dosya ve klasörleri** hostingde sitenin klasörüne yükleyin (ör. `public_html/barkod/`).
   cPanel’de *Dosya Yöneticisi → Yükle* ile RAR/ZIP’i yükleyip *Çıkart* diyebilirsiniz.
2. Tarayıcıda `https://alanadiniz.com/barkod/` adresini açın, adınızı yazın.
   Üst barda **Ortak · 1 kişi** görünüyorsa kurulum tamamdır.
3. Bu linki ekibe gönderin. Telefonda Chrome: menü → **Ana ekrana ekle** · Safari: Paylaş → **Ana Ekrana Ekle**.

Kayıtlar sunucuda otomatik oluşturulan **`veri/`** klasöründe tutulur ve bu klasör dışarıya kapatılır
(`.htaccess`). Üst bar **Bağlantı yok** veya “yazma izni yok” diyorsa, `veri` klasörüne (yoksa site klasörüne)
yazma izni verin (cPanel → izinler → 755).

> Nginx kullanan bir sunucudaysanız `.htaccess` çalışmaz; `veri/` klasörüne erişimi sunucu ayarından kapatın.

## Birlikte çalışma

- Üst bardaki gösterge: **Ortak · 3 kişi** (bağlı), **Gönderiliyor** (sarı), **Bağlantı yok** (kırmızı).
- İnternet kesilse de okutmaya devam edilir; kayıtlar bağlantı gelince otomatik gönderilir.
- Bir kişinin eklediği yeni barkod diğerlerinde de hemen eşleşir; aynı barkodu iki kişi aynı anda “Bulunamadı”
  işaretlese de tek kayıt oluşur.
- **Excel İndir** herhangi bir cihazdan yapılabilir; ekibin tüm kayıtlarını içerir.
- **Yeni sayım:** *Ayarlar → Yeni Sayım Başlat*. Herkesin kayıtları temizlenir, tüm cihazlar sıfırlanır;
  eski kayıtlar sunucuda `veri/arsiv/` klasörüne yedeklenir.
- Site linkini bilen herkes okutma yapabilir; linki yalnızca ekiple paylaşın.

## Excel çıktısı

*Kayıtlar → Excel İndir* (telefonda *Paylaş* ile WhatsApp / e-posta / Drive’a gönderilebilir):

| Sayfa | İçerik |
|---|---|
| Ürün Stok Kartı Ana Dosya | Liste + **Yeni Barkod**, **Kontrol Durumu**, **Kontrol Tarihi**, **Kontrol Eden**, **Stok Adedi**, **Palet Adedi**, **Koli Adedi**, **Koli İçi Adet** |
| Yeni Ürünler | Barkod, Ürün Adı, Marka, Durum (*Yeni Ürün* / *Bulunamadı*), Not, Tarih, Ekleyen, Stok Adedi |
| Tarama Geçmişi | Her işlemin tarihi, barkodu, sonucu, ürün adı ve okutan kişi |
| Düzenlenenler | Düzenlenen her alan: stok kodu, ürün adı, alan, eski değer, yeni değer, düzenleyen, tarih |
| Sayım Girişleri | Her sayım girişi ayrı satırda: stok kodu, barkod, ürün adı, adet, palet adedi, paletteki koli adedi, koli adedi, koli içi adet, sayan, tarih, ürünün toplam stok adedi |

Yanlış eklenen barkod veya ürün *Kayıtlar* sekmesinden çöp kutusu ile geri alınabilir (ekipte herkes için geri alınır).

## Bilgisayar kullanımı

Geniş ekranda masaüstü düzeni açılır: sol menü, iki sütunlu tarama ekranı, sıralanabilir ürün tablosu.

- **USB / el barkod okuyucu:** imleç her zaman barkod kutusunda durur; art arda okutmanız yeterli, hiçbir yere
  tıklamanız gerekmez. Okuyucu barkod sonuna Enter veya Tab eklese de çalışır. Eşleşme yok penceresi kapanınca
  imleç kendiliğinden barkod kutusuna döner.
- **Bilgisayar kamerası:** “Kamerayı Başlat” ile açılır; birden fazla kamera varsa değiştirme düğmesi çıkar.
- **Kısayollar:** `/` arama kutusuna gider, `Esc` açık pencereyi kapatır.

`index.html` dosyasına çift tıklayarak da açılabilir; bu durumda sunucu olmadığı için tek cihaz olarak çalışır.

## Ürün listesini güncellemek (Ayarlar)

*Ayarlar → Excel Yükle* ile kendi Excel’inizi seçin (veya kutuya sürükleyip bırakın). Program dosyayı okur, kaç ürün
olduğunu ve mevcut listeye göre kaç ürünün eklendiğini / çıkarıldığını gösterir; onaylayınca yeni liste kullanılır.

- **Hostingde:** liste sunucuya kaydedilir (`veri/urun-listesi.xlsx`) ve ekipteki herkese birkaç saniye içinde
  kendiliğinden gelir.
- **Çift tıklayarak açtığınızda:** liste o bilgisayarın tarayıcısına kaydedilir.
- Yapılmış kontrol, yeni barkod ve sayımlar ürünlere **Satıcı Stok Kodu** ile bağlıdır: liste sıralansa, araya ürün
  eklense ya da ürün çıkarılsa da kayıtlar doğru ürünlerde kalır. (Stok kodu boş / tekrarlı ürünler barkoduyla eşleşir.)
- Listeden çıkarılan bir ürünün kayıtları Excel çıktısında görünmez; ürün tekrar eklenirse geri gelir.
- *Varsayılan listeye dön* yüklenen listeyi kaldırır.
- Excel çıktısı, kullanılan listenin kendi düzeniyle (sütunlarıyla) oluşturulur.

Sayfada **Barkod** ve **Ürün Adı** başlıkları olması yeterlidir.

## Dosyalar

```
index.html               arayüz
app.css                  mobil + masaüstü tasarım
app.js                   okuma, eşleştirme, arama, ortak çalışma, Excel yazma
api.php                  ortak kayıt sunucusu (PHP, veritabanı gerekmez)
sw.js                    çevrimdışı çalışma
data/urun-listesi.xlsx   varsayılan ürün listesi
data/urun-listesi.js     aynı listenin gömülü kopyası (çift tıklayarak açmak için)
vendor/                  SheetJS (Excel) ve html5-qrcode (barkod okuma) kütüphaneleri
veri/                    (sunucuda otomatik oluşur) ortak kayıtlar ve arşiv
```
