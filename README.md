# Ôn từ tiếng Trung (bản web điện thoại)

Web tĩnh duy nhất 1 chức năng: **ôn flashcard** (nhớ/quên + hoàn tác), đồng bộ
với app laptop qua file `sync.json` trong repo private `LearnChineseSync`.

- Layout **1 cột** tối ưu màn xoay ngang (~860×320 CSS px, Redmi 12).
- Không backend, không build-time secret. Token PAT (quyền Contents read/write
  repo sync) do người dùng nhập trên máy mình, chỉ nằm trong `localStorage`.

## Chạy thử trên điện thoại thật (trước khi deploy)

```sh
npm install
npm run dev -- --host
```

Mở IP LAN hiện trên terminal bằng Chrome điện thoại (cùng Wifi).

## Đẩy lên repo public + bật Pages (làm 1 lần)

```sh
git push -u origin main
```

Rồi trên github.com/HoanDC-Git/Learn_Chinese_Web: **Settings → Pages →
Build and deployment → Source: GitHub Actions**. Mỗi lần push lên `main`,
workflow tự build + deploy. Web có tại:

`https://hoandc-git.github.io/Learn_Chinese_Web/`

Trên điện thoại: mở URL → nhập token 1 lần → **Add to Home Screen** để chạy
standalone (mất thanh URL, thêm ~40px chiều cao).

## Luồng dùng hằng ngày

1. Tắt app laptop (tự đẩy snapshot lên `LearnChineseSync`).
2. Mở web → chọn **Hôm nay** (hoặc ngày đã mở khóa) → **Học bài** → ôn → kết quả tự lưu.
3. Mở app laptop (tự kéo kết quả về).

Ba nút ngày hiển thị số thẻ tương ứng. **Ngày mai** chỉ mở sau khi hoàn
thành hết thẻ hôm nay; **Ngày kia** mở sau khi hoàn thành cả hôm nay và ngày
mai. Ngày không còn thẻ nào được coi là đã hoàn thành. Nếu còn kết quả chưa
đẩy lên cloud, web chặn bắt đầu ngày mới để tránh ghi đè dữ liệu cũ.

## Quy ước sync (khớp app laptop)

`sync.json`: `{ version (UTC epoch, tăng đơn điệu), updated_by: laptop|phone,
updated_at, cards: [{ id, hanzi, pinyin, meaning, level, next_review,
remembered }], completed_days: ["YYYY-MM-DD"], session_lock: { client_id,
device, acquired_at, expires_at } | null }`. Phone gửi `remembered:
true/false` cho từng thẻ đã ôn; laptop tái tính SRS từ level trong DB.

- `completed_days` là các ngày local đã học xong, dùng để mở khóa ngày kế
  tiếp. Web giữ thêm một bản trong `localStorage` để mở khóa ngay cả khi lần
  đẩy gần nhất bị lỗi mạng.
- `session_lock` là khóa mềm 2 giờ. Web phải ghi khóa này trước khi vào phiên
  và trả khóa khi xong; nếu laptop đang giữ khóa, web báo và không cho học.
  Học offline vẫn được nhưng có cảnh báo vì không khóa được thiết bị kia.
- Khóa/ngày hoàn thành chỉ sửa đúng các trường của chúng, **không tăng
  `version`**, để không kích hoạt áp lại kết quả cũ.
- Khi lưu, web merge kết quả vào bản cloud **mới nhất** (lấy sha tươi) rồi mới
  PUT — không ghi đè mù. Các cờ `remembered` của phiên trước còn trên cloud
  phải được giữ nguyên khi push phiên mới; chỉ laptop xóa cờ sau khi đã kéo về.
  Nếu xóa sớm, laptop sẽ bỏ qua các thẻ đó và mất tiến trình học trên điện thoại.
# Learn_Chinese_Web
# Learn_Chinese_Web
