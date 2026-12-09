# دليل تجهيز سيرفر الشبكات الخاص بتطبيق HawazinTime (Ubuntu Server + Cloudflare Tunnel)

> **ملاحظة لمساعد Antigravity في بيئة العمل:**
> هذا المجلد (`hawazin-relay`) هو سيرفر Relay خفيف ومستقل خاص بتطبيق **HawazinTime** (يعمل بـ Node.js بدون أي مكتبات خارجية على `http://127.0.0.1:47900`).
> **لا تعدّل كود تطبيق HawazinTime ولا `package.json` الرئيسي** — مهمتك فقط إكمال تشغيل السيرفر على جهاز Ubuntu Server حتى يعمل رابط الفحص `https://sync.hawazintime.men/health` ويرجع `{"ok":true,"service":"hawazin-relay",...}`.

---

## ✅ ما تم إنجازه مسبقاً (جاهز بالكامل — لا يحتاج إعادة!)
- [x] شراء وتفعيل الدومين **`hawazintime.men`** على Cloudflare.
- [x] تفعيل **Cloudflare Zero Trust (Free Plan)**.
- [x] إنشاء النفق (Tunnel) باسم **`hawazin-relay`**.
- [x] إضافة المسار (Published Application Route): **`https://sync.hawazintime.men`** ← **`http://127.0.0.1:47900`**.
- [x] حفظ أمري التثبيت (Debian 64-bit: `Install cloudflared` + `sudo cloudflared service install ...`) في ملاحظات جوال المستخدم.
- [x] حرق فلاشة **Ubuntu Server 24.04 LTS** بـ Rufus وجاهزة للإقلاع.

---

## 🔧 المتبقي تنفيذه في مكان العمل (خطوة بخطوة)

### الخطوة 1: تثبيت Ubuntu Server 24.04 LTS على البيسي الإضافي
1. وصّل البيسي الإضافي **بكيبل شبكة (Ethernet)** واشبك فلاشة أوبنتو وأقلع منها.
2. امشِ على الإعدادات الافتراضية (`Continue` / `Done`).
3. أنشئ حساب المستخدم (مثلاً: `hawazin` + كلمة مرور تتذكرها).
4. **مهم جداً:** في شاشة **SSH Setup** فعّل خيار **`Install OpenSSH server`**.
5. بعد انتهاء التثبيت وإعادة التشغيل، سجّل عنوان الـ IP الداخلي الظاهر على الشاشة (مثال: `192.168.1.50`).
6. *(اختياري ومهم)* في **BIOS** البيسي الإضافي فعّل **`Restore on AC Power Loss → Power On`** عشان يشتغل السيرفر لحاله إذا انقطعت الكهرباء ورجعت.

---

### الخطوة 2: الدخول عبر SSH وتثبيت Node.js 22 و PM2
من PowerShell على أي جهاز ويندوز في نفس شبكة العمل:
```powershell
ssh hawazin@192.168.1.50
```
ثم نفّذ الأوامر التالية داخل أوبنتو:
```bash
sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2
```

---

### الخطوة 3: تنزيل وتشغيل سيرفر `hawazin-relay` (يعمل 24/7 تلقائياً)
نفّذ الأوامر التالية في SSH:
```bash
mkdir -p ~/hawazin-relay
curl -fsSL https://raw.githubusercontent.com/Abo0odi333/HawazinTime/main/hawazin-relay/package.json -o ~/hawazin-relay/package.json
curl -fsSL https://raw.githubusercontent.com/Abo0odi333/HawazinTime/main/hawazin-relay/server.js -o ~/hawazin-relay/server.js
cd ~/hawazin-relay
pm2 start server.js --name hawazin-relay
pm2 save
pm2 startup
```
*(إذا طبع لك `pm2 startup` أمراً يبدأ بـ `sudo env PATH=...` انسخه ونفّذه مرة واحدة عشان يشتغل السيرفر تلقائياً بعد كل إعادة تشغيل).*

**التحقق المحلي:**
```bash
curl http://127.0.0.1:47900/health
```
المتوقع:
```json
{"ok":true,"service":"hawazin-relay","version":"1.0.0","networks":0,"onlineHosts":0,"uptimeSec":5}
```

---

### الخطوة 4: تشغيل نفق Cloudflare (`cloudflared`)
الصق في شاشة SSH الأمرين المحفوظين في جوال المستخدم من Cloudflare (Debian 64-bit):
1. أمر **`Install cloudflared`** (تثبيت الحزمة).
2. أمر **`sudo cloudflared service install <TOKEN>`** (تثبيت وتشغيل الخدمة تلقائياً 24/7).

*(للتأكد أن خدمة النفق شغّالة: `sudo systemctl status cloudflared`).*

---

### الخطوة 5: التأكيد النهائي من خارج الشبكة
افتح الرابط التالي من متصفح الجوال (على بيانات الجوال 5G/4G):
```
https://sync.hawazintime.men/health
```
إذا ظهر:
```json
{"ok":true,"service":"hawazin-relay","version":"1.0.0",...}
```
**انتهى التجهيز بنجاح 100%!**

ارجع لمحادثتك الرئيسية في الجهاز الأساسي وقل «تم، السيرفر شغّال على `https://sync.hawazintime.men`»، وسيتم ربطه مباشرة في **HawazinTime** وإصدار التحديث!
