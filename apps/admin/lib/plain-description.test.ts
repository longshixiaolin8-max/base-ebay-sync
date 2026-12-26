import { describe, expect, it } from "vitest";
import { descriptionHtml, plainDescription } from "./plain-description";

const TAIL = "<h3>Original description (Japanese)</h3><p>・刻印 : 925<br>中古品です</p>";
const HTML = `<h2>Ball Bead Bracelet</h2><ul><li>Condition: Used</li><li>Brand: A &amp; B</li></ul><p>Please check all photos for details.</p>${TAIL}`;

describe("the English description as plain lines", () => {
  it("shows no HTML, leaves the quoted Japanese out, and comes back the same", () => {
    const p = plainDescription(HTML)!;
    expect(p.text).toBe("■ Ball Bead Bracelet\n\n・Condition: Used\n・Brand: A & B\n\nPlease check all photos for details.");
    expect(p.original).toBe(TAIL);
    expect(descriptionHtml(p)).toBe(HTML);
  });

  it("turns an edit into HTML, with anything typed kept as text", () => {
    const p = plainDescription(HTML)!;
    const text = p.text.replace("・Brand: A & B", "・Brand: Unbranded\n・Hallmark: 925").replace("details.", "details.\nSize < 20 cm <script>");
    expect(descriptionHtml({ ...p, text })).toBe(
      `<h2>Ball Bead Bracelet</h2><ul><li>Condition: Used</li><li>Brand: Unbranded</li><li>Hallmark: 925</li></ul><p>Please check all photos for details.<br>Size &lt; 20 cm &lt;script&gt;</p>${TAIL}`,
    );
  });

  it("reads spaced-out HTML and several headings", () => {
    const p = plainDescription("<h2>Ring</h2>\n<p>One<br/>Two</p>\n<h3>Size</h3>\n<ul>\n <li>US 7</li>\n</ul>")!;
    expect(p.text).toBe("■ Ring\n\nOne\nTwo\n\n■ Size\n\n・US 7");
  });

  it("leaves HTML it could not give back alone", () => {
    for (const html of ["<p><strong>Bold</strong></p>", "<table><tr><td>1</td></tr></table>", '<p style="color:red">x</p>', "loose text", "<p>・not a list</p>", "<h3>First</h3><p>x</p>"]) {
      expect(plainDescription(html)).toBeNull();
    }
  });
});
