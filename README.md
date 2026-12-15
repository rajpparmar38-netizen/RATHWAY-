# RATHWAY: ऐप + सर्वर, एक ही पैकेज

सर्वर (`server.js`) ही ऐप (`public/`) भी दिखाता है। यानी एक ही जगह डालना है, और वही लिंक फ़ोन में इंस्टॉल हो जाएगा।

## 1. कंप्यूटर पर आज़माएँ
```
npm start        # फिर http://localhost:3000 खोलें (OTP स्क्रीन पर ही दिख जाएगा)
npm test         # सर्वर का टेस्ट
```

## 2. इंटरनेट पर डालें (Render.com)
1. इस फ़ोल्डर को GitHub पर डालें (नई repo बनाकर upload)।
2. render.com > New > Web Service > अपनी repo चुनें। Build खाली, Start: `npm start`
3. Environment में डालें: `SECRET` (कोई लंबा गुप्त शब्द), `DEV_OTP=0`, `BASE_URL` (Render का लिंक, जैसे https://rathway.onrender.com)
4. Deploy के बाद वह लिंक फ़ोन के Chrome में खोलें > तीन बिंदु > "Install app" / "Add to Home screen"।
5. APK के लिए वही लिंक pwabuilder.com पर डालें > Android।

ध्यान: `DEV_OTP=0` करते ही OTP स्क्रीन पर नहीं दिखेगा, इसलिए SMS सेवा (`SMS_WEBHOOK`) जोड़ना ज़रूरी है। शुरुआती टेस्ट के लिए `DEV_OTP` हटाए रखें, पर आम लोगों को लिंक न दें।
Render की फ्री सेवा में डेटा रीस्टार्ट पर मिट जाता है। असली इस्तेमाल के लिए Persistent Disk (या Postgres) लें।

## 3. WhatsApp / SMS
`.env.example` देखें। `WA_TOKEN`, `WA_PHONE_ID`, `WA_TEMPLATE` डालने पर बुकिंग तय होते ही ग्राहक और ड्राइवर दोनों को ट्रैकिंग लिंक के साथ WhatsApp जाएगा (Meta से टेम्पलेट मंज़ूर चाहिए)।

## लाइव ट्रैकिंग कैसे चलती है
ड्राइवर ऐप में Online होकर लोकेशन की अनुमति दे। हर 8 सेकंड में फ़ोन का GPS सर्वर पर जाता है। "मेरी बुकिंग" में "🗺️ लाइव मैप खोलें" से `/t/<token>` पेज खुलता है, जिसमें असली मैप पर गाड़ी चलती है (OpenStreetMap)।

## अभी बाकी
किराया सर्वर पर निकालना, Postgres, UPI पेमेंट, ड्राइवर के दस्तावेज़, गाँव की खोज (Google Places/OSM), Play Store की तैयारी।
