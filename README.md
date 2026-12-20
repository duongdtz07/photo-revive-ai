# Phục Chế Ảnh Cũ (TrueFace Restore)

Công cụ web phục chế ảnh cũ bằng AI Gemini của Google: sửa vết rách, ố vàng, mờ, tô màu ảnh đen trắng, **và luôn giữ đúng khuôn mặt người trong ảnh**.

Toàn bộ chạy trong trình duyệt bằng HTML/JS thuần: không cần cài đặt, không cần build. Chạy được trên máy tính, điện thoại và iPad.

**Mục lục**

- [Ba cách sử dụng](#ba-cách-sử-dụng)
- [Cách 1: Dùng trên máy của bạn](#cách-1-dùng-trên-máy-của-bạn-làm-1-lần)
- [Cách 2: Chia sẻ cho người thân](#cách-2-chia-sẻ-cho-người-thân-dùng-chung-một-api-key)
- [Hướng dẫn sử dụng (in ra dán cạnh máy)](#hướng-dẫn-sử-dụng-in-ra-dán-cạnh-máy)
- [Tính năng](#tính-năng)
- [Cho người phát triển](#cho-người-phát-triển)
- [Giới hạn](#giới-hạn)
- [Bảo mật](#bảo-mật)

## Ba cách sử dụng

| Cách | Phù hợp khi | API key nằm ở đâu |
| --- | --- | --- |
| Mở `trueFace-restore/index.html` trên máy | Chỉ mình bạn dùng, trên một máy | Trình duyệt của máy đó |
| Đưa thư mục `trueFace-restore` lên Netlify Drop | Muốn dùng cả trên điện thoại/iPad của mình | Trình duyệt của từng máy |
| Triển khai lên Cloudflare Workers | Cả nhà dùng chung một API key, có giới hạn số ảnh mỗi ngày | Máy chủ Cloudflare (người dùng chỉ cần mã truy cập) |

## Cách 1: Dùng trên máy của bạn (làm 1 lần)

1. **Lấy API key:** vào https://aistudio.google.com/apikey → *Create API key* → bật thanh toán (*Set up billing*) cho project đó, vì gói miễn phí không tạo được ảnh. Nên đặt *Budget alert* để giới hạn chi phí.
2. **Mở công cụ:**
   - Cách đơn giản: bấm đúp `trueFace-restore/index.html`. Có thể tạo lối tắt (alias) ra màn hình Desktop, đặt tên "Phục chế ảnh".
   - Hoặc đưa lên mạng miễn phí để dùng cả trên điện thoại/iPad: kéo riêng thư mục `trueFace-restore` vào https://app.netlify.com/drop → nhận được một đường link → mở link đó và lưu vào màn hình chính / dấu trang.
3. **Nhập key:** bấm **⚙ Cài đặt** (góc trên bên phải) → nhập mật khẩu cài đặt → dán API key → **Lưu**.
   - Key chỉ lưu trong trình duyệt của máy đó, không nằm trong code, nên đưa trang lên mạng vẫn an toàn. Mỗi máy/trình duyệt cần nhập key 1 lần.
   - Đổi mật khẩu cài đặt: chạy `printf '%s' 'MAT_KHAU_MOI' | shasum -a 256` rồi thay giá trị `SETTINGS_PASS_SHA256` trong `trueFace-restore/app.js`.
4. Mặc định dùng Nano Banana 3 (`gemini-nano-banana-3`), bản nháp 1K và bản chốt 2K. Có thể đổi trong *Tùy chỉnh nâng cao* (lựa chọn được nhớ lại).

## Cách 2: Chia sẻ cho người thân (dùng chung một API key)

Trang web và một máy chủ nhỏ cùng chạy trên Cloudflare Workers (gói miễn phí). API key nằm trên máy chủ; người thân chỉ cần **mã truy cập**. Cần có Node.js; chạy các lệnh sau trong thư mục gốc của dự án:

```bash
npx wrangler@4 login                        # mở trình duyệt, đăng nhập hoặc tạo tài khoản Cloudflare
npx wrangler@4 deploy                       # in ra link https://trueface-restore.<tên>.workers.dev
npx wrangler@4 secret put GEMINI_API_KEY    # dán API key khi được hỏi
npx wrangler@4 secret put ACCESS_CODE       # đặt mã truy cập khó đoán, ví dụ tạo bằng: openssl rand -hex 6
```

Gửi người thân link kèm mã: `https://trueface-restore.<tên>.workers.dev/#ma=MÃ`. Mở link là dùng được, không cần nhập gì. Ai có link này cũng dùng được, nên chỉ gửi riêng.

Mã truy cập (`ACCESS_CODE`) **không phải** API key của Google. Đừng ghi mã này vào README hay bất kỳ tệp nào trong repo.

**Vận hành:**

- **Giới hạn chi phí:** `DAILY_IMAGE_LIMIT` trong `wrangler.toml` (mặc định 50 ảnh/ngày cho cả nhà, tính theo giờ Việt Nam). Sửa xong chạy lại `deploy`. Nên đặt thêm giới hạn chi tiêu cho key phía Google.
- Giới hạn tính theo số ảnh, không theo số tiền: ảnh 4K hoặc Nano Banana Pro đắt hơn.
- **Lộ mã:** chạy lại `npx wrangler@4 secret put ACCESS_CODE` với mã mới; mã cũ hết tác dụng ngay.
- Nhập sai mã 20 lần trong ngày thì địa chỉ mạng đó bị chặn tới hôm sau.
- **Cập nhật công cụ:** chạy lại `npx wrangler@4 deploy`.

## Hướng dẫn sử dụng (in ra dán cạnh máy)

1. Bấm **"Chọn ảnh từ máy"** → chọn ảnh cũ.
2. Chọn kiểu phục chế. Không biết chọn gì thì để **"Tự động"**.
3. Bấm nút tím **"PHỤC CHẾ ẢNH"**, đợi khoảng nửa phút. Ảnh hiện ra là **bản nháp** (nhỏ, rẻ) để xem có đúng người không.
   Chưa ưng thì bấm **"Làm bản khác"**.
4. Ưng bản nào thì bấm **"⭐ Xuất bản chốt"**: AI phóng to đúng bản đó lên 2K, không vẽ lại.
5. Bấm nút xanh **"Lưu ảnh về máy"** (ảnh nằm trong thư mục *Tải về / Downloads*).
6. Làm ảnh tiếp theo: bấm **"Làm ảnh khác"**.

## Tính năng

- **8 kiểu phục chế:** Tự động, Như ảnh chụp mới (AI tự thêm chi tiết da, tóc, vải để ảnh nét như vừa chụp), Chân dung, Tô màu, Ảnh rách/hỏng nặng, Ảnh ố vàng/phai, Chỉ làm rõ, Tranh vẽ.
- **Mức độ phục chế** Nhẹ / Vừa / Mạnh. Ở mọi mức, khuôn mặt luôn được giữ đúng người.
- **Tự nhận diện ảnh** ngay khi chọn: đen trắng / sepia / màu, số người, mức hư hỏng, độ phân giải. Yêu cầu gửi cho AI tự điều chỉnh theo ảnh (ảnh nhóm, mặt nhỏ, ảnh mờ…).
- **AI ghi chú riêng cho từng ảnh:** chỗ hỏng cần sửa và nét riêng phải giữ. Ghi chú được đưa vào yêu cầu; xem và sửa được ở bước 1.
- Giới tính và độ tuổi chỉ dùng để tham khảo; AI không dùng chúng để sửa khuôn mặt.
- **So sánh trước/sau** bằng thanh kéo, lịch sử các bản đã làm, và "Sửa tiếp ảnh này" để xử lý nhiều bước. Khi sửa tiếp, ảnh gốc ban đầu cũng được gửi kèm để AI giữ đúng khuôn mặt.
- **Tùy chỉnh nâng cao:** yêu cầu thêm / loại trừ, số người trong ảnh, mô hình (Nano Banana 3 / Pro / 2.5 Flash), độ phân giải bản nháp (1K/2K/4K) và bản chốt (2K/4K), tỉ lệ khung, tạo 1–3 bản một lần, **xem và sửa tay yêu cầu gửi tới AI**.
- **Làm qua web Gemini (miễn phí):** sao chép ảnh gốc độ phân giải đầy đủ kèm yêu cầu viết riêng cho web.
- Thông báo lỗi tiếng Việt dễ hiểu, tự thử lại 1 lần khi máy chủ bận, nút Hủy và tự dừng sau 3 phút, nhắc khi đổi ảnh / đóng trang mà chưa lưu ảnh.

## Cho người phát triển

### Cấu trúc thư mục

```
trueFace-restore/     Trang web tĩnh (đây là phần được đưa lên mạng)
  index.html          Giao diện
  styles.css
  app.js              Giao diện, gọi API, hiển thị kết quả, cài đặt
  prompt.js           Kiểu phục chế, mức độ, tùy chọn, danh sách mô hình, buildPrompt()
  analyze.js          Nhận diện ảnh (thống kê điểm ảnh + 1 lần gọi mô hình văn bản)
server/worker.mjs     Cloudflare Worker: giữ API key, kiểm tra mã truy cập, đếm ảnh mỗi ngày
wrangler.toml         Cấu hình Worker (DAILY_IMAGE_LIMIT, Durable Object "Usage")
tests/                Kiểm thử bằng node:test
tools/eval.mjs        So sánh A/B prompt cũ và mới trên ảnh thật
```

| Tệp | Nội dung |
| --- | --- |
| `trueFace-restore/prompt.js` | Các kiểu phục chế, mức độ, tùy chọn và hàm `buildPrompt()` tạo yêu cầu có cấu trúc (ưu tiên: danh tính → giống ảnh gốc → chất lượng). Danh sách `MODELS` cũng nằm ở đây. |
| `trueFace-restore/analyze.js` | Nhận diện ảnh: thống kê điểm ảnh (đen trắng/sepia/màu) và 1 lần gọi `gemini-3.5-flash-lite` (`ANALYSIS_MODEL`) trả về JSON (số người, hư hỏng, thời kỳ). |
| `trueFace-restore/app.js` | Giao diện, gọi API, kết quả. Các hằng số `MAX_INPUT_SIDE` (3072 px) và `REQUEST_TIMEOUT_MS` (3 phút) ở đầu tệp. |
| `server/worker.mjs`, `wrangler.toml` | Máy chủ giữ API key, kiểm tra mã truy cập, đếm số ảnh mỗi ngày. |

### Chạy thử và kiểm thử

Không cần `npm install`; chỉ cần Node.js.

```bash
# Kiểm thử
node --test tests/*.test.*js

# Chạy thử Worker trên máy (cần tệp .dev.vars chứa GEMINI_API_KEY=... và ACCESS_CODE=...; đừng commit tệp này)
npx wrangler@4 dev

# So sánh A/B prompt trên thư mục ảnh thật, rồi mở eval-out/index.html
GEMINI_API_KEY=... node tools/eval.mjs ./anh-thu --runs 2 [--style auto] [--model gemini-nano-banana-3] [--out eval-out]
```

Mỗi ảnh kết quả trong `tools/eval.mjs` tốn 1 lần gọi API (5 ảnh × 2 lần × 2 prompt = 20 lần gọi).

### Vì sao kết quả giống ảnh gốc hơn bản cũ

- Yêu cầu cũ bảo AI "vẽ lại tóc/quần áo", "dựng lại chi tiết mặt", "như ảnh studio hiện đại", tức là vẽ ra một ảnh mới. Yêu cầu mới chỉ bảo AI phục chế, và cấm làm đẹp, đổi tuổi, đổi khuôn mặt.
- "Giữ như ảnh gốc" không còn ép về tỉ lệ khung gần nhất (việc ép này gây cắt/bù ảnh). API được để tự giữ đúng tỉ lệ của ảnh đầu vào.
- Ảnh JPEG/WebP không quá 3072 px được gửi nguyên bản, không nén lại.

## Giới hạn

- **Không thể tự động điều khiển trang gemini.google.com** từ công cụ này: trang web Gemini không có API công khai, trình duyệt chặn điều khiển trang khác tên miền, và tự động hóa có thể vi phạm điều khoản. Vì vậy chế độ web là sao chép–dán có hướng dẫn.
- Web Gemini và API dùng cùng dòng mô hình nhưng **không giống hệt nhau**: web có hướng dẫn hệ thống riêng, có thể đổi phiên bản mô hình và có hạn mức riêng. Cùng một yêu cầu, kết quả hai bên có thể khác nhau.
- Mô hình tạo ảnh không có tham số "khóa khuôn mặt". Việc giữ đúng người chỉ dựa vào yêu cầu, nên với mặt rất nhỏ hoặc rất mờ AI vẫn có thể đoán sai. Nên tạo 2–3 bản rồi chọn bản giống nhất, hoặc dùng mức "Nhẹ".
- Bước nhận diện ảnh tốn thêm một lần gọi mô hình văn bản (rất rẻ). Nếu bước này lỗi, công cụ vẫn chạy với nhận diện cơ bản từ điểm ảnh.
- Mỗi yêu cầu tối đa khoảng 20 MB. Ảnh lớn được thu nhỏ về 3072 px.
- Google ngừng các mô hình cũ theo lịch tại https://aistudio.google.com/docs/deprecations. Khi một mô hình ngừng chạy, sửa danh sách `MODELS` trong `prompt.js` (và `ANALYSIS_MODEL` trong `analyze.js`).

## Bảo mật

- **Không bao giờ commit** API key của Google hay mã truy cập (`ACCESS_CODE`) vào repo, kể cả trong README. Bí mật chỉ đặt bằng `wrangler secret put` hoặc nhập trong ⚙ Cài đặt.
- API key của Google ở Cách 1 chỉ nằm trong trình duyệt của máy đã nhập; ở Cách 2 chỉ nằm trên máy chủ Cloudflare.
- Nếu một mã hay key lỡ bị lộ, hãy đổi ngay: `ACCESS_CODE` bằng `npx wrangler@4 secret put ACCESS_CODE`, API key Google tại https://aistudio.google.com/apikey.
