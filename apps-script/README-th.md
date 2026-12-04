# คู่มือติดตั้ง TEPUIA 75 บน Google Sheets + GitHub Pages

> ค่า `execUrl` (URL ที่ลงท้าย `/exec`) และ Client ID เป็นค่า **สาธารณะ** เก็บใน repo สาธารณะได้อย่างปลอดภัย แต่ **ห้ามใส่ Client secret, รหัสผ่าน หรือ token ใด ๆ** ลงใน repo หรือ `config.js` เด็ดขาด

ระบบมี 3 ส่วน: **หน้าเว็บ** (GitHub Pages, โฟลเดอร์ `site/`) → **ตัวกลาง** (Google Apps Script, ไฟล์ `apps-script/Code.gs`) → **ฐานข้อมูล** (Google Sheets)

ของที่ต้องมี: บัญชี Gmail ส่วนตัว, บัญชี GitHub (ชื่อผู้ใช้ในคู่มือเขียนว่า `<github-user>`)

ลำดับที่ต้องทำ: **ส่วน 1ก → ส่วน 2 → ส่วน 1ข → ส่วน 3 → ส่วน 5 → ส่วน 6 → ส่วน 7** (ส่วน 4 ทำตอนอัปเดตโค้ดภายหลัง, ส่วน 7 ทำครั้งเดียวตอนย้ายข้อมูลเดิม, ส่วน 8 ทำครั้งเดียวเพื่อเปิดใช้ Daily Report)
เหตุผล: ต้องได้ Client ID จากส่วน 2 ก่อน จึงจะใส่ลง Apps Script แล้ว Deploy ได้

> คำเตือน: วางเฉพาะไฟล์ `apps-script/Code.gs` ลงใน Apps Script เท่านั้น
> **ห้าม** วางไฟล์ในโฟลเดอร์ `tests/` (เช่น `fakegas.js`, `mocks.js`) เด็ดขาด เพราะเป็นของปลอมสำหรับเทสต์ ใครก็เข้าระบบได้

---

## ส่วน 1ก — สร้าง Sheet และ Apps Script

1. เปิด <https://sheets.google.com> ด้วย Gmail ที่จะใช้เป็นเจ้าของระบบ แล้วกด **Blank spreadsheet**
2. ตั้งชื่อไฟล์ด้านซ้ายบน เช่น `TEPUIA75-DB`
3. เมนู **Extensions** → **Apps Script** (จะเปิดแท็บใหม่)
4. ในหน้า Apps Script: คลิกไฟล์ `Code.gs` ทางซ้าย, เลือกโค้ดเดิมทั้งหมด (Ctrl+A) แล้วลบ
5. เปิดไฟล์ `apps-script/Code.gs` บน GitHub: `https://github.com/<github-user>/<repo>` → โฟลเดอร์ `apps-script` → `Code.gs` แล้วกดปุ่ม **Copy raw file** (หรือกด **Raw** แล้ว Ctrl+A, Ctrl+C) จากนั้นกลับมาวางลงใน `Code.gs` ของ Apps Script ให้ **แทนที่ทั้งหมด** (Ctrl+A แล้ว Ctrl+V)
6. กดไอคอนดิสก์ **Save project** (หรือ Ctrl+S)
7. ที่แถบด้านบน ช่อง dropdown เลือกฟังก์ชัน **setup** แล้วกด **Run**
8. ครั้งแรกจะขึ้น **Authorization required** → กด **Review permissions** → เลือกบัญชี Gmail ของคุณ
   → ถ้าขึ้น "Google hasn't verified this app" ให้กด **Advanced** → **Go to (ชื่อโปรเจกต์) (unsafe)** → **Allow**
   (ปกติเพราะเป็นสคริปต์ของคุณเอง)
9. รอจน **Execution log** ขึ้น `Execution completed` (อาจมีข้อความเตือนว่ายังไม่ได้ตั้ง `CLIENT_ID` — ไม่เป็นไร จะตั้งใน 1ข)
10. กลับไปที่แท็บ Google Sheet จะเห็นแท็บใหม่ `users`, `projects`, `doclog`, `counters` และอีเมลของคุณถูกใส่ในแท็บ `users` เป็นผู้ดูแล (admin) ให้แล้ว

ไปทำ **ส่วน 2** ต่อ

---

## ส่วน 2 — Google Cloud Console (OAuth Client ID)

1. เปิด <https://console.cloud.google.com> ด้วย Gmail เดิม (ถ้ามีหน้าข้อตกลง ให้ติ๊กยอมรับ → **Agree and continue**)
2. ด้านบนซ้ายคลิกตัวเลือกโปรเจกต์ → **New project** → ตั้งชื่อ `tepuia75` → **Create** → รอสักครู่แล้วเลือกโปรเจกต์นี้
3. เมนู ☰ → **APIs & Services** → **OAuth consent screen**
   (ถ้าหน้าตาเป็นแบบใหม่ จะอยู่ที่ **Google Auth Platform** → กด **Get started**)
4. กรอก:
   - **App name**: `TEPUIA 75`
   - **User support email**: เลือก Gmail ของคุณ
   - **Audience**: เลือก **External**
   - **Contact information**: ใส่ Gmail ของคุณ
   - ติ๊กยอมรับ **User Data Policy** → **Continue** → **Create**
5. ตั้งค่า scope (ขอแค่พื้นฐาน): เมนู **Data Access** (หรือขั้น **Scopes**) → **Add or remove scopes** → ติ๊กเฉพาะ
   `.../auth/userinfo.email`, `.../auth/userinfo.profile`, `openid` → **Update** → **Save**
   **อย่าเพิ่ม scope อื่น** (ไม่ต้องขอสิทธิ์อ่าน Drive/Sheets ของใคร)
6. กำหนดว่าใครล็อกอินได้: เมนู **Audience**
   - สถานะ **Testing** (แนะนำ): เฉพาะอีเมลใน **Test users** เท่านั้นที่ล็อกอินได้ สูงสุด 100 คน — ทีม 5–6 คนก็พอ
     → กด **Add users** → ใส่ Gmail ของทุกคนที่จะใช้ (รวมตัวเอง) → **Save**
   - หรือกด **Publish app** เพื่อให้ Gmail ใดก็ได้ล็อกอินผ่านหน้า Google (แต่สิทธิ์ใช้งานจริงยังถูกจำกัดด้วยแท็บ `users` ใน Sheet อยู่ดี)
   - หมายเหตุ: ใน Testing ถ้ามีคนไม่อยู่ใน Test users จะเจอหน้า "Access blocked" ก่อนถึงตัวแอปเลย
7. เมนู **Clients** (หรือ **APIs & Services** → **Credentials**) → **Create client** (หรือ **+ Create credentials** → **OAuth client ID**)
8. **Application type**: เลือก **Web application**, **Name**: `tepuia75-web`
9. หัวข้อ **Authorized JavaScript origins** กด **+ Add URI** แล้วใส่
   `https://<github-user>.github.io`
   - ใส่แค่โดเมน **ไม่มี path** (ห้ามมี `/tepuia...`) และ **ไม่มี `/` ท้าย** ต้องเป็น `https` ตัวพิมพ์เล็กตรงกับชื่อผู้ใช้ GitHub
   - (ถ้าจะทดสอบในเครื่อง เพิ่ม `http://localhost:8000` ได้อีกบรรทัด)
   - ช่อง **Authorized redirect URIs** ปล่อยว่าง
10. กด **Create** → จะมีหน้าต่างแสดง **Client ID** ลงท้ายด้วย `.apps.googleusercontent.com` → กดไอคอนคัดลอก เก็บไว้ (ไม่ต้องใช้ Client secret)
    - เก็บ Client ID นี้ไว้ส่งให้ Claude พร้อม `/exec` URL (ดูส่วน 5)
    - Origin ที่เพิ่งเพิ่ม อาจใช้เวลาหลายนาทีถึงไม่กี่ชั่วโมงกว่าจะมีผล

---

## ส่วน 1ข — ใส่ CLIENT_ID แล้ว Deploy

1. กลับไปหน้า Apps Script → ไอคอนฟันเฟือง **Project Settings** (ซ้ายมือ)
2. เลื่อนลงหัวข้อ **Script Properties** → **Add script property**
   - **Property**: `CLIENT_ID`
   - **Value**: วาง Client ID ที่คัดลอกมา (ไม่มีช่องว่างหน้า-หลัง)
   → **Save script properties**
3. กลับไป **Editor** (ไอคอน `<>`) เลือกฟังก์ชัน **setup** แล้วกด **Run** อีกครั้ง
   (ทำทุกครั้งที่เปลี่ยน `CLIENT_ID` เพราะต้องล้างแคช 6 ชั่วโมง)
4. กด **Deploy** (มุมขวาบน) → **New deployment**
5. กดไอคอนฟันเฟืองข้าง **Select type** → เลือก **Web app**
6. กรอก:
   - **Description**: `v1`
   - **Execute as**: **Me (อีเมลของคุณ)**
   - **Who has access**: **Anyone**
   (ไม่ต้องกลัว: โค้ดตรวจ Google ID token และแท็บ `users` ทุกคำขอ คนนอกอ่านข้อมูลไม่ได้)
7. กด **Deploy** (อนุญาตสิทธิ์เพิ่มถ้าถูกถาม)
8. คัดลอก **Web app URL** ที่ลงท้ายด้วย `/exec` เก็บไว้ — นี่คือ `execUrl`
   (ต้องเป็น URL แบบ `https://script.google.com/macros/s/.../exec` ไม่ใช่ `/dev`)

---

## ส่วน 3 — แท็บ users (ใครใช้ระบบได้)

ระบบยอมเฉพาะอีเมลที่อยู่ในแท็บ `users` ของ Google Sheet เท่านั้น (นอกนั้นขึ้น "บัญชีนี้ยังไม่ได้รับอนุญาต — ติดต่อผู้ดูแล")

1. เปิด Google Sheet → แท็บ `users` (แถวแรกคือหัวคอลัมน์ `email | name | admin | old_names` ห้ามแก้)
2. เพิ่มทีละแถว ใต้ข้อมูลเดิม:
   - **email**: Gmail ที่ล็อกอิน (พิมพ์เล็กทั้งหมด ไม่มีช่องว่าง)
     **ต้องตรงกับที่ Google แสดงทุกตัวอักษร รวมถึงจุด (`.`)** เช่น ถ้า Google แสดง `somchai.j@gmail.com` ต้องใส่ `somchai.j@gmail.com` ไม่ใช่ `somchaij@gmail.com`
     (Gmail ส่งไปถึงกันได้ทั้งสองแบบ แต่ระบบนี้เทียบตามที่ Google แจ้งตอนล็อกอินเท่านั้น)
     วิธีดูอีเมลที่ถูกต้อง: ให้เจ้าของบัญชีเปิด <https://myaccount.google.com> → **ข้อมูลส่วนตัว** (Personal info) → **อีเมล** แล้วคัดลอกมาทั้งบรรทัด
   - **name**: ชื่อที่ให้แสดงในเอกสาร
   - **admin**: `TRUE` สำหรับผู้ดูแล (แก้/ลบของคนอื่นได้) ปล่อยว่างหรือ `FALSE` สำหรับผู้ใช้ทั่วไป
   - **old_names**: ชื่อที่เคยใช้กับข้อมูลเก่าในแอป Claude เดิม คั่นด้วย `,` (ถ้าไม่มีปล่อยว่าง) — ใช้ให้ข้อมูลเก่าเป็นของคนนั้น
3. ถ้าใช้สถานะ **Testing** ต้องเพิ่มอีเมลเดียวกันใน **Test users** (ส่วน 2 ข้อ 6) ด้วย
4. ไม่ต้อง Deploy ใหม่ — แก้ชีตแล้วมีผลทันที (ผลตรวจสิทธิ์ของ token เดิมอาจค้างแคชได้ไม่เกินเวลาหมดอายุของ token)
5. ลบสิทธิ์: ลบแถวนั้นออกจากแท็บ `users`

---

## ส่วน 4 — อัปเดต Code.gs ภายหลัง

การบันทึกโค้ดอย่างเดียว **ไม่ทำให้** เว็บแอปใช้โค้ดใหม่ ต้องออกเวอร์ชันใหม่:

1. วางโค้ดใหม่ใน `Code.gs` → **Save project**
2. **Deploy** → **Manage deployments**
3. กดไอคอนดินสอ **Edit** ที่ deployment ปัจจุบัน
4. **Version**: เลือก **New version** → **Deploy**
5. URL `/exec` เดิมยังใช้ได้ ไม่ต้องแก้ `config.js`
   (อย่ากด **New deployment** เพราะจะได้ URL ใหม่)

---

## ส่วน 5 — ใส่ค่าในเว็บ และเปิด GitHub Pages

1. **ปกติคุณไม่ต้องแก้ `config.js` เอง** — ส่ง `execUrl` (ส่วน 1ข ข้อ 8) และ Client ID (ส่วน 2 ข้อ 10) ให้ Claude (ผู้ดูแลโค้ด) แล้ว Claude จะแก้ `site/config.js` และ push ให้ จากนั้นข้ามไปข้อ 3
   ทางเลือก (ทำเองได้): บน GitHub เปิดไฟล์ `site/config.js` → กดไอคอนดินสอ (**Edit this file**) แก้เป็นข้างล่าง → **Commit changes...** → เลือก **Commit directly to the main branch** → **Commit changes**
2. รูปแบบไฟล์ `site/config.js` (ค่าของคุณ):

   ```js
   window.TEPUIA_CONFIG={execUrl:'https://script.google.com/macros/s/xxxx/exec',clientId:'xxxx.apps.googleusercontent.com'};
   ```

   นี่คือที่เดียวที่เก็บค่าสองตัวนี้ (ปล่อยว่างทั้งคู่ = แอปไม่ใช้ Google)
3. **ตั้ง Pages ก่อน push/รันครั้งแรก:** บน GitHub เปิด repo → **Settings** → เมนูซ้าย **Pages**
4. **Build and deployment** → **Source**: เลือก **GitHub Actions**
5. หลัง push เข้า `main` (โดย Claude หรือคุณ) เปิดแท็บ **Actions** ดูว่า workflow **Deploy site to GitHub Pages** รันสำเร็จ (เครื่องหมายถูกสีเขียว) — workflow จะนำโฟลเดอร์ `site/` ขึ้นเว็บทุกครั้งที่ push เข้า `main`
   (ถ้าเพิ่งตั้ง Source หลัง push ให้กด **Run workflow** ที่หน้า workflow นั้น)
6. เว็บอยู่ที่ `https://<github-user>.github.io/<ชื่อ-repo>/` (ถ้า repo ชื่อ `<github-user>.github.io` จะอยู่ที่ราก)

## ส่วน 6 — เช็กระบบ

1. เปิด `https://<github-user>.github.io/<ชื่อ-repo>/check.html`
2. ล็อกอินด้วย Gmail (ถ้าไม่ขึ้นหน้าต่างอัตโนมัติ จะมีปุ่ม Sign in with Google ให้กด)
3. ต้องได้ ✅ ครบ 6 ขั้น และบรรทัดสุดท้าย "ทุกขั้นผ่าน — ระบบพร้อมใช้งาน":
   1. อ่านค่า config.js
   2. เข้าสู่ระบบด้วย Google
   3. ตรวจสิทธิ์ (whoami)
   4. เพิ่มข้อมูลทดสอบ (add)
   5. อ่านข้อมูลทดสอบ (get)
   6. ลบข้อมูลทดสอบ (del)
4. หน้านี้เพิ่มเอกสารชั่วคราว 1 รายการใน `x_drcfg` แล้วลบทิ้งทันที ไม่กระทบข้อมูลจริง
   (ถ้าขั้นกลางล้มเหลวและมีแถวค้างในแท็บ `x_drcfg` ที่มี `_check` ให้ลบแถวนั้นเองได้)

---

## แก้ปัญหา

| อาการ | สาเหตุ / วิธีแก้ |
|---|---|
| ขึ้น `Error 400: origin_mismatch` หรือ "The given origin is not allowed for the given client ID" | Authorized JavaScript origins ไม่ตรงกับที่เปิดเว็บ ตรวจว่าเป็น `https://<github-user>.github.io` ตัวพิมพ์เล็ก ไม่มี path ไม่มี `/` ท้าย แล้วกด Save และรอไม่กี่นาที |
| "Access blocked: ... has not completed the Google verification process" / `Error 403: access_denied` | สถานะ Testing และอีเมลนี้ไม่อยู่ใน **Test users** (ส่วน 2 ข้อ 6) เพิ่มอีเมลหรือกด Publish app |
| ขึ้น "บัญชีนี้ยังไม่ได้รับอนุญาต — ติดต่อผู้ดูแล" | อีเมลไม่อยู่ในแท็บ `users` (ส่วน 3) ตรวจตัวสะกด/พิมพ์เล็ก/ไม่มีช่องว่าง และล็อกอินด้วย Gmail ถูกบัญชี |
| ใส่อีเมลในแท็บ `users` แล้ว แต่ยังขึ้น "ยังไม่ได้รับอนุญาต" (Gmail ที่มีจุด) | จุดในอีเมลต้องตรงกับที่ Google แสดง เช่น `somchai.j@gmail.com` กับ `somchaij@gmail.com` ถือเป็นคนละค่า ให้เจ้าของบัญชีดูที่ myaccount.google.com → ข้อมูลส่วนตัว → อีเมล แล้วแก้แถวใน `users` ให้ตรง (พิมพ์เล็ก) |
| `runImportSeed` ขึ้น `No SEED` | ยังไม่ได้สร้างไฟล์ `Seed` หรือไม่ได้กด Save หลังวาง (ส่วน 7 ข้อ 3–5) |
| `runImportSeed` ขึ้น `unknown collection ...` / `invalid id ...` / `is not an object` | ไฟล์ seed.json ไม่ถูกต้อง **ยังไม่มีข้อมูลใดถูกเขียน** ส่งข้อความ error ทั้งบรรทัดให้ Claude เพื่อทำไฟล์ใหม่ |
| เปลี่ยน/แก้ `CLIENT_ID` แล้วยังถูกปฏิเสธ (AUTH) | ต้องรัน `setup()` ใน Apps Script อีกครั้งเพื่อล้างแคช และตรวจว่า Client ID ใน Script properties กับใน `config.js` เป็นค่าเดียวกันเป๊ะ |
| แก้ Code.gs แล้วพฤติกรรมไม่เปลี่ยน | ยังไม่ได้ออกเวอร์ชันใหม่ ทำตามส่วน 4 |
| check.html ขั้น 1 ❌ | `site/config.js` ยังว่าง หรือยังไม่ได้ push / Pages ยังไม่ deploy ใหม่ (ดูแท็บ Actions) |
| check.html ขั้น 2 ❌ / ไม่มีปุ่มล็อกอิน | โหลด Google Sign-In ไม่ได้ (อินเทอร์เน็ต/ตัวบล็อกโฆษณา) หรือ origin ไม่ถูก ดู Console ของเบราว์เซอร์ (F12) |
| check.html ขั้น 3 ❌ ข้อความ `[AUTH]` | Client ID ไม่ตรงกัน หรือยังไม่รัน `setup()` หลังตั้ง `CLIENT_ID` |
| check.html ขั้น 3 ❌ ข้อความ `[OFFLINE]` | `execUrl` ผิด (ต้องลงท้าย `/exec`) หรือ Who has access ไม่ใช่ **Anyone** หรือยังไม่ได้ Deploy |
| check.html ขั้น 4–6 ❌ ข้อความ `busy` | มีคนเขียนพร้อมกัน ลองกดรีเฟรชหน้า |

---

## ส่วน 7 — นำเข้าข้อมูลเดิมจากแอป Claude (ทำครั้งเดียว)

ทำหลังจากส่วน 6 ผ่านแล้ว และหลังจาก Claude แจ้งว่าแอปเดิมถูกตั้งเป็น **อ่านอย่างเดียว** แล้ว (เพื่อไม่ให้มีใครเพิ่มข้อมูลในแอปเดิมระหว่างย้าย)

1. Claude (ผู้ดูแลโค้ด) จะส่งไฟล์ `seed.json` ให้ พร้อมบอกจำนวนรายการที่ควรได้ (เช่น projects 1, doclog 7)
2. ตรวจว่า `Code.gs` ใน Apps Script เป็นเวอร์ชันล่าสุดจาก GitHub (ถ้าไม่แน่ใจ ทำส่วน 4 ข้อ 1–4 ก่อน)
3. ในหน้า Apps Script แถบซ้ายหัวข้อ **Files** กดปุ่ม **+** → **Script** → ตั้งชื่อ `Seed` แล้วกด Enter (จะได้ไฟล์ `Seed.gs`)
4. ในไฟล์ `Seed.gs`: ลบโค้ดตัวอย่างที่มีอยู่ทั้งหมด แล้วพิมพ์ `var SEED = ` (มีช่องว่างหลัง `=`)
   จากนั้นเปิด `seed.json` ด้วย Notepad → Ctrl+A → Ctrl+C แล้วกลับมาวางต่อท้ายบรรทัดนั้น (Ctrl+V) และพิมพ์ `;` ปิดท้ายสุด
5. กด **Save project** (ไอคอนดิสก์ หรือ Ctrl+S) — ถ้าขึ้นข้อความ Syntax error แปลว่าวางไม่ครบ ให้ทำข้อ 4 ใหม่
6. ที่แถบด้านบน ช่อง dropdown เลือกฟังก์ชัน **runImportSeed** (ต้องเลือกตอนเปิดไฟล์ `Code.gs` อยู่) แล้วกด **Run**
7. ดูที่ **Execution log** ด้านล่าง ต้องมีบรรทัดแบบนี้ และตัวเลขตรงกับที่ Claude บอก:
   `importSeed: {"projects":1,"doclog":7,"counters":...,"skipped":0}`
   - ถ้าขึ้น error (สีแดง) **ยังไม่มีข้อมูลใดถูกเขียน** — คัดลอกข้อความ error ส่งให้ Claude
8. ลบไฟล์ `Seed.gs`: เอาเมาส์ชี้ที่ `Seed.gs` ทางซ้าย → กด **⋮** → **Delete** → ยืนยัน แล้วกด **Save project**
   (ไม่ต้อง Deploy ใหม่ — การนำเข้าเขียนลง Sheet โดยตรง)
9. เปิด Google Sheet ตรวจว่าแท็บ `projects`, `doclog` (และ `x_...` ถ้ามี) มีข้อมูล แล้วเปิดเว็บ เลือกโปรเจกต์ ดูหน้า **สถานะเอกสาร**
   - เลขที่เอกสารใหม่จะต่อจากเลขสูงสุดของข้อมูลเดิมให้อัตโนมัติ (ไม่ออกเลขซ้ำ)

หมายเหตุ:
- รันซ้ำได้โดยไม่เกิดรายการซ้ำ (รายการเดิมถูกเขียนทับด้วยค่าใน seed) — **แต่อย่ารันซ้ำหลังทีมเริ่มใช้งานแล้ว** เพราะจะเขียนทับสถานะ/การแก้ไขที่ทำในระบบใหม่ด้วยข้อมูลเก่า
- เจ้าของข้อมูลเก่าถูกจับคู่จากคอลัมน์ `old_names` ในแท็บ `users` (ส่วน 3) ดังนั้นกรอก `old_names` ให้ครบ **ก่อน** รัน ถ้าจับคู่ไม่ได้ รายการนั้นจะเป็นของคนที่รัน (คุณ)

---

## ส่วน 8 — อัปเดตเพื่อใช้ Daily Report

หน้า Daily Report (`dr.html`) เก็บรูปแบบ plan และรูปแนบไว้ใน Google Drive ของเจ้าของระบบ (โฟลเดอร์ `TEPUIA75-files`) จึงต้องอัปเดต Apps Script และกดอนุญาตสิทธิ์ Drive **ครั้งเดียว** ทำด้วย Gmail เจ้าของระบบ (บัญชีเดียวกับที่ทำส่วน 1ก)

1. **วาง Code.gs ใหม่:** ในหน้า Apps Script เปิด `Code.gs` → Ctrl+A → วางโค้ดจาก `apps-script/Code.gs` บน GitHub ให้แทนที่ทั้งหมด (วิธีคัดลอกเหมือนส่วน 1ก ข้อ 5)
2. **เปิดไฟล์ appsscript.json:** แถบซ้ายกดไอคอนเฟือง **Project Settings** → ติ๊ก **Show "appsscript.json" manifest file in editor**
3. กลับไปที่ **Editor** (ไอคอน `< >`) จะเห็นไฟล์ `appsscript.json` ทางซ้าย → คลิกเปิด → Ctrl+A → วางเนื้อหาจาก `apps-script/appsscript.json` บน GitHub ให้แทนที่ทั้งหมด
4. กด **Save project** (ไอคอนดิสก์ หรือ Ctrl+S)
   - ถ้าขึ้น error เรื่อง manifest แปลว่าวาง `appsscript.json` ไม่ครบ ให้ทำข้อ 3 ใหม่
5. **อนุญาตสิทธิ์ Drive:** เปิด `Code.gs` → ช่อง dropdown เลือกฟังก์ชัน **setup** → กด **Run**
   - จะขึ้น **Authorization required** → **Review permissions** → เลือกบัญชีเจ้าของระบบ
   - ถ้าขึ้น "Google hasn't verified this app" ให้กด **Advanced** → **Go to (ชื่อโปรเจกต์) (unsafe)**
   - หน้ารายการสิทธิ์จะมีข้อ **"See, edit, create, and delete only the specific Google Drive files you use with this app"** → กด **Allow** (หรือ **Continue**; ถ้ามีช่องติ๊กให้ติ๊ก **Select all** ก่อน)
   - รอจน **Execution log** ขึ้น `Execution completed` — ใน Google Drive (My Drive) จะมีโฟลเดอร์ `TEPUIA75-files` เกิดขึ้น
   - `appsscript.json` เปิดบริการ **Drive API (v3)** ไว้แล้ว (เห็นใต้ **บริการ/Services** ทางซ้าย) ต้องมีอันนี้ ไม่งั้นอัปโหลดแบบ/รูปจะขึ้น "Drive refused access" ถ้าไม่เห็น ให้กด **+** ข้าง Services → เลือก **Drive API** v3 → Add
6. **Deploy เวอร์ชันใหม่:** **Deploy** → **Manage deployments** → กดไอคอนดินสอ **Edit** → **Version**: เลือก **New version** → **Deploy**
   - URL `/exec` เดิมยังใช้ได้ ไม่ต้องแก้ `config.js` (อย่ากด **New deployment**)
7. **ลองใช้:** เปิด `https://<github-user>.github.io/<repo>/dr.html` (หรือกดปุ่ม **Daily Report** ที่หัวแอปฟอร์ม) → แท็บ **แบบ plan** → **+ เพิ่มแบบ** แล้วอัปโหลดไฟล์ทดสอบ
   - ถ้าอัปโหลดไม่สำเร็จ และขึ้นข้อความเกี่ยวกับสิทธิ์ (permission / authorization) แปลว่ายังไม่ได้ทำข้อ 5 หรือยังไม่ได้ Deploy ข้อ 6

หมายเหตุ:
- **สิทธิ์ของ Apps Script คนละเรื่องกับปุ่มล็อกอิน:** สิทธิ์ Drive ในข้อ 5 เป็นสิทธิ์ที่ **เจ้าของระบบ** ให้กับสคริปต์ เพื่อให้สคริปต์สร้างและอ่านไฟล์ใน Drive ของเจ้าของ ทำครั้งเดียว ส่วนปุ่ม **เข้าสู่ระบบด้วย Google** ในหน้าเว็บใช้แค่ยืนยันว่าเป็นใคร (อีเมล) ไม่ได้ให้เว็บเข้าถึง Drive ของคนที่ล็อกอิน สมาชิกทีมจึงไม่ต้องกดอนุญาต Drive และไม่ต้องแก้อะไรใน Google Cloud Console (ส่วน 2)
- สคริปต์ขอเฉพาะสิทธิ์ `drive.file` คือเข้าถึงได้เฉพาะไฟล์ที่สคริปต์สร้างเอง ไม่เห็นไฟล์อื่นใน Drive และไฟล์ไม่ได้ถูกแชร์เป็นสาธารณะ
- **ห้ามลบ** โฟลเดอร์ `TEPUIA75-files` และโฟลเดอร์ย่อยข้างใน — รูปแบบและรูปแนบที่อัปโหลดไว้จะหายหมด (เปลี่ยนชื่อหรือย้ายได้ สคริปต์จำโฟลเดอร์ไว้ด้วยรหัส ไม่ใช่ชื่อ)
- ครั้งต่อไปที่อัปเดต Code.gs ทำตามส่วน 4 ตามปกติ (ต้องทำข้อ 2–5 ของส่วนนี้ใหม่เฉพาะเมื่อ `appsscript.json` เปลี่ยน)
