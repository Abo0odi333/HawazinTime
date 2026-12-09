# دليل تجهيز سيرفر الشبكات الخاص بتطبيق HawazinTime (Ubuntu Server + Cloudflare Tunnel)

> **ملاحظة لمساعد Antigravity في بيئة العمل:**
> هذا المجلد (`hawazin-relay`) هو سيرفر Relay خفيف ومستقل خاص بتطبيق **HawazinTime** (مكتوب بـ Node.js بدون أي مكتبات خارجية، يعمل على البورت `47900`).
> مهمتك مساعدة المستخدم خطوة بخطوة في تثبيت وتشغيل هذا السيرفر على جهاز **Ubuntu Server 24.04 LTS** وربطه بالإنترنت عبر **Cloudflare Tunnel** حتى يعمل رابط الفحص `https://YOUR_DOMAIN/health` ويرجع `{"ok":true,"service":"hawazin-relay",...}`.
> **لا تعدّل كود تطبيق HawazinTime ولا `package.json` الرئيسي** — بعد ما يجهز الرابط، المستخدم سيعود لجهازه الرئيسي لربط الرابط بالتطبيق وإصدار التحديث.

---

## المرحلة 1: تثبيت Ubuntu Server 24.04 LTS على البيسي الإضافي
1. حمّل ملف النظام **Ubuntu Server 24.04 LTS** من: https://ubuntu.com/download/server
2. احرق الملف على فلاشة (4 جيجا فأكثر) باستخدام برنامج **Rufus**.
3. وصّل البيسي الإضافي **بكيبل شبكة (Ethernet)** وأقلع من الفلاشة.
4. أثناء التثبيت:
   - اختر الإعدادات الافتراضية (`Continue` / `Done`).
   - أنشئ حسابك (مثلاً اسم المستخدم: `hawazin` وكلمة مرور تتذكرها).
   - **مهم جداً:** في شاشة **SSH Setup** فعّل خيار **`Install OpenSSH server`** عشان تتحكم فيه عن بُعد بدون شاشة ولا كيبورد.
5. بعد إعادة التشغيل، سجّل عنوان الـ IP الداخلي الظاهر على الشاشة (مثال: `192.168.1.50`).
6. **في الـ BIOS:** فعّل خيار **`Restore on AC Power Loss → Power On`** عشان يشتغل السيرفر لحاله تلقائياً إذا انقطعت الكهرباء ورجعت.

---

## المرحلة 2: تجهيز أوبنتو عبر SSH
من PowerShell على أي جهاز ويندوز في نفس شبكة العمل:
```powershell
ssh hawazin@192.168.1.50
```
ثم نفّذ الأوامر التالية داخل أوبنتو:
```bash
sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs git
sudo npm install -g pm2
```

---

## المرحلة 3: تنزيل وتشغيل سيرفر `hawazin-relay` (يعمل 24/7 تلقائياً)
انسخ مجلد `hawazin-relay` إلى أوبنتو (عن طريق `git clone` أو `scp`):

### الطريقة الأسرع (سحب مباشر من GitHub):
```bash
mkdir -p ~/hawazin-relay
curl -fsSL https://raw.githubusercontent.com/Abo0odi333/HawazinTime/main/hawazin-relay/package.json -o ~/hawazin-relay/package.json
curl -fsSL https://raw.githubusercontent.com/Abo0odi333/HawazinTime/main/hawazin-relay/server.js -o ~/hawazin-relay/server.js
cd ~/hawazin-relay
pm2 start server.js --name hawazin-relay
pm2 save
pm2 startup
```
*(إذا طبع لك `pm2 startup` أمراً يبدأ بـ `sudo env PATH=...` انسخه ونفّذه مرة واحدة فقط عشان يشتغل السيرفر تلقائياً مع كل إعادة تشغيل للجهاز).*

### التحقق المحلي أن السيرفر شغّال:
```bash
curl http://127.0.0.1:47900/health
```
المفروض يرجّع لك:
```json
{"ok":true,"service":"hawazin-relay","version":"1.0.0","networks":0,"onlineHosts":0,"uptimeSec":5}
```

---

## المرحلة 4: ربط السيرفر بالإنترنت عبر Cloudflare Tunnel (بدون فتح أي بورت في الراوتر)
1. سجّل دخول في [dash.cloudflare.com](https://dash.cloudflare.com) (اربط دومينك المجاني/الرخيص في Cloudflare).
2. من القائمة الجانبية: **Zero Trust ← Networks ← Tunnels ← Create a tunnel ← Cloudflared**.
3. سمّ النفق مثلاً `hawazin-relay`.
4. اختر نظام **Debian / Ubuntu (64-bit)** وانسخ أمر تثبيت `cloudflared` والصقه في شاشة SSH على أوبنتو (يثبّته كخدمة دائمة تعمل تلقائياً مع التشغيل).
5. في تبويب **Public Hostname** اضغط **Add a public hostname**:
   - **Subdomain:** `sync` (ليصبح الرابط مثلاً `https://sync.yourdomain.com`)
   - **Service Type:** `HTTP`
   - **URL:** `localhost:47900`
   - اضغط **Save**.

---

## المرحلة 5: التأكيد النهائي
افتح الرابط التالي من متصفح جوالك (على بيانات الجوال 5G/4G للتأكد أنه يشتغل من خارج الشبكة):
```
https://sync.yourdomain.com/health
```
إذا ظهر لك:
```json
{"ok":true,"service":"hawazin-relay","version":"1.0.0",...}
```
**مبروك! السيرفر جاهز 100%!**

ارجع لمحادثتك الرئيسية في HawazinTime وأرسل لي رابط النفق (`https://sync.yourdomain.com`)، وسأربطه مباشرة في التطبيق وأفعّل ميزة **«إنشاء شبكة / انضمام لشبكة»** وأنزّل التحديث فوراً!
