import { describe, expect, it } from 'vitest';
import { joinTypedMath, prettifyPlainMath, tidyTex } from './math';
import { renderRich } from './render';

const T = String.raw;

describe('công thức gõ dở dang trong đề thật', () => {
  it.each([
    [T`Cho cấp số cộng (u_n) có u_\(1 = 2\) và d = 3`, T`Cho cấp số cộng \((u_{n})\) có \(u_{1} = 2\) và d = 3`],
    [T`lim (4n^2 - 3n + 1)/(2n^2 + 5) khi`, T`\(\lim \frac{4n^{2} - 3n + 1}{2n^{2} + 5}\) khi`],
    [T`lim (4 - 3/n + 1/n^2)/(2 + 5/n^2) = 2.`, T`\(\lim \frac{4 - \frac{3}{n} + \frac{1}{n^{2}}}{2 + \frac{5}{n^{2}}} = 2\).`],
    [T`S_\(4 = u\)_1 . (1 - q^4)/(1 - q) = 3 . [1 - (-2)^\(4\)]/3`, T`\(S_{4} = u_{1} . \frac{1 - q^{4}}{1 - q} = 3 . [1 - (-2)^{4}]/3\)`],
    ['b) Đúng: x^2 = 4. c) Sai', T`b) Đúng: \(x^{2} = 4\). c) Sai`],
    ['mặt phẳng (AG_1G_2) cắt', T`mặt phẳng \((AG_{1}G_{2})\) cắt`],
    ['là C_td = 5', T`là \(C_{\text{td}} = 5\)`],
    [T`có u_\(\frac{5}{u}\)_\(2 = q\)^\(3\)`, T`có \(\frac{u_{5}}{u_{2}} = q^{3}\)`],
    ['tỉ số u_5/u_2 = 8', T`tỉ số \(\frac{u_{5}}{u_{2}} = 8\)`],
    ['Chu vi C_đáy = 36', T`Chu vi \(C_{\text{đáy}} = 36\)`],
    [T`S_\(4 = u\)_1 . (1 - q^4)/(1 - q) = 3 . [1 - (-2)^\(4]/[1 - (-2)] = -15\).`, T`\(S_{4} = u_{1} . \frac{1 - q^{4}}{1 - q} = 3 . [1 - (-2)^{4}]/[1 - (-2)] = -15\).`],
    ['x^(n+1) và x^-1 và x^12', T`\(x^{n+1}\) và \(x^{-1}\) và \(x^{12}\)`],
  ])('%s', (src, out) => expect(joinTypedMath(src)).toBe(out));

  it.each(['Điền vào chỗ trống ____ và a) ___', 'gửi tới ten_file@x.vn', 'vận tốc 40 km/h, tỉ lệ 3/4, ngày 20/11', T`\(a = 1\), \(b = 2\)`, 'x ≤ 3 ⇒ y'])('lúc hiển thị không đụng: %s', (s) => expect(joinTypedMath(s)).toBe(s));

  it('chạy lại lần nữa không đổi thêm', () => {
    const once = prettifyPlainMath(T`S_\(4 = u\)_1 . (1 - q^4)/(1 - q), lim (4 - 3/n)/(2 + 5/n^2)`)!;
    expect(prettifyPlainMath(once)).toBe(once);
  });
});

describe('nhập từ Word', () => {
  it.each([
    ['saved $200. After buying it, 5/7 remained => $280', T`saved $200. After buying it, \(\frac{5}{7}\) remained ⇒ $280`],
    ['Tính $x^2$ biết', T`Tính \(x^2\) biết`],
    ['5!=120', '5!=120'],
    ['ngày 20/11 và 5/9/2026', 'ngày 20/11 và 5/9/2026'],
    ['x thuộc [1; 2)', T`x thuộc [1; 2)`],
  ])('%s', (src, out) => expect(prettifyPlainMath(src)).toBe(out));
});

describe('tidyTex', () => {
  it.each([
    [T`-√(1 - \frac{16}{25})`, T`-\sqrt{1 - \frac{16}{25}}`],
    [T`n -> +\infty`, T`n \to  +\infty`],
    [T`\sin x + cos x`, T`\sin x + \cos  x`],
    [T`\text{khi x -> 1}`.replace(' -> ', ' '), T`\text{khi x 1}`],
    [T`\vec{AB} + \hat{ABC}`, T`\overrightarrow{AB} + \widehat{ABC}`],
    [T`\begin{array}{ll} a & b \end{array}`, T`\begin{array}{ll} a & b \end{array}`],
    [T`abc + xy \mathrm{cm}`, T`abc + xy \mathrm{cm}`],
  ])('%s', (src, out) => expect(tidyTex(src)).toBe(out));
  it('giữ khoảng trắng của chữ trong công thức', () => {
    expect(tidyTex('diện tích = 5 cm^2')).toBe(T`\text{diện tích }= 5\,\mathrm{cm}^2`);
  });
  it('phân số trong hệ phương trình được giãn dòng', () => {
    expect(tidyTex(T`\begin{cases}\frac{1}{2}\\x\end{cases}`)).toBe(T`\begin{cases}\dfrac{1}{2}\\[0.55em]x\end{cases}`);
  });
});

it('renderRich: ghép hỏng thì vẫn hiện như bản gốc, công thức lỗi vẫn được báo', () => {
  expect(renderRich('u_n = 2').html).toContain('katex');
  expect(renderRich(T`x^2 và \(\frac{1\)`).errors).toHaveLength(1);
});
