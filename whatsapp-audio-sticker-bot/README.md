# بوت واتساب: فيديو ← ستيكر صوتي 🎧 (WhatsApp Cloud API الرسمي)

تبعت فيديو للبوت على واتساب، يرد عليك **برسالة صوتية** تعملها Forward لأي حد.
- عايز جزء معين؟ اكتب في كابشن الفيديو مثلاً `0:05-0:12`
- أقصى مدة 30 ثانية (`MAX_SECONDS`)
- أقصى حجم فيديو في واتساب 16MB

---

## الخطوة 1: اعمل App على Meta
1. ادخل https://developers.facebook.com واعمل حساب مطوّر (بحساب فيسبوك عادي).
2. **My Apps ← Create App**، واختار الاستخدام بتاع **WhatsApp** (Connect with customers through WhatsApp).
3. هيطلب منك تربط أو تعمل **Business portfolio**، اعمل واحد باسمك وخلاص.

## الخطوة 2: خد البيانات من صفحة WhatsApp ← API Setup
- **Temporary access token** ← ده `WHATSAPP_TOKEN` (بيخلص بعد 24 ساعة، تحت هتلاقي إزاي تعمل واحد دايم)
- **Phone number ID** ← ده `PHONE_NUMBER_ID` (ده الـ ID، **مش** رقم الموبايل)
- في خانة **To**: ضيف رقم موبايلك وأكّده بالكود اللي هيوصلك. الرقم التجريبي بيرد على 5 أرقام بس.

ومن **App settings ← Basic** خد **App secret** ← ده `APP_SECRET`.

`VERIFY_TOKEN`: اختار أي كلمة سر من دماغك، مثلاً `my-secret-123`.

## الخطوة 3: شغّل البوت (محتاج `ffmpeg`)
```bash
pip install -r requirements.txt
export WHATSAPP_TOKEN="..."
export PHONE_NUMBER_ID="..."
export APP_SECRET="..."
export VERIFY_TOKEN="my-secret-123"
python bot.py
```
البوت هيشتغل على بورت 8000.

علشان تجرّب من جهازك، واتساب محتاج لينك `https` يوصل للبوت. نزّل [ngrok](https://ngrok.com/download) وشغّل:
```bash
ngrok http 8000
```
هيديك لينك زي `https://abcd-1234.ngrok-free.app`.

## الخطوة 4: اربط الـ Webhook
في **WhatsApp ← Configuration ← Webhook ← Edit**:
- **Callback URL:** `https://اللينك-بتاعك/webhook`
- **Verify token:** نفس الكلمة اللي في `VERIFY_TOKEN`
- دوس **Verify and save**
- وبعدين في **Webhook fields** دوس **Manage** واعمل **Subscribe** على `messages`

## الخطوة 5: جرّب ✅
من موبايلك ابعت أي رسالة للرقم التجريبي (اللي ظاهر في API Setup)، هيرد عليك بالتعليمات.
ابعتله فيديو، وهيرجعلك رسالة صوتية.

---

## توكن دايم (علشان مايخلصش كل 24 ساعة)
1. ادخل https://business.facebook.com/settings ← **Users ← System users ← Add** (اعمله Admin).
2. **Assign assets**: اختار الـ App بتاعك وادّيله Full control.
3. **Generate new token**: اختار الـ App، والصلاحيات `whatsapp_business_messaging` و `whatsapp_business_management`، ومدة **Never**.
4. حط التوكن الجديد مكان `WHATSAPP_TOKEN`.

## تشغيله على طول (من غير جهازك)
فيه `Dockerfile` جاهز. تقدر ترفعه مثلاً على [Render](https://render.com):
**New ← Web Service ← اختار الريبو ← Root directory:** `whatsapp-audio-sticker-bot`، وحط المتغيرات في **Environment**.
وبعدين غيّر الـ Callback URL في Meta للينك اللي Render هيديهولك + `/webhook`.
> الخطة المجانية في Render بتنام لو مافيش استخدام، فأول رسالة بعد فترة ممكن تتأخر شوية.

## عايز رقم حقيقي بدل التجريبي؟
من **API Setup ← Add phone number**. الرقم لازم **مايكونش متسجل على واتساب** (لا عادي ولا Business).
ولو عايز أي حد يكلّم البوت (مش بس الـ 5 أرقام)، لازم تحول الـ App لـ **Live** وتعمل Business verification.

## حماية
- ماتنشرش التوكن ولا الـ App secret في أي مكان.
- البوت بيتأكد من توقيع Meta (`APP_SECRET`) علشان محدش يبعتله رسايل مزيفة.
