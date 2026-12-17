"""Rebuild the standalone Cliprush download with Python 3."""
import base64
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parent


def read(name):
    return (root / name).read_text(encoding="utf-8")


def asset(name, mime):
    encoded = base64.b64encode((root / "assets" / name).read_bytes()).decode("ascii")
    return f'url("data:{mime};base64,{encoded}")'


css = read("style.css").replace("url(assets/dm-sans.woff2)", asset("dm-sans.woff2", "font/woff2"))
css = css.replace("url(assets/moments.webp)", "var(--banner)")
css += "\n:root{--banner:" + asset("moments.webp", "image/webp") + "}\n"
page = read("index.html").replace('<link rel="stylesheet" href="style.css">',
                                  "<style>\n" + css + "</style>")
# Inline scripts must run after the DOM exists, since defer only works on external scripts.
pattern = r'<script defer src="([^"]+)"></script>'
scripts = "\n".join("<script>\n" + read(name) + "\n</script>" for name in re.findall(pattern, page))
page = re.sub(pattern, "", page).replace("</body>", scripts + "\n</body>")
page += "\n<!-- DM Sans\n" + read("assets/DM-Sans-LICENSE.txt") + "\n-->\n"
(root / "Cliprush.html").write_text(page, encoding="utf-8")

# Fixed metadata keeps the archive reproducible across builds.
with ZipFile(root / "Cliprush.zip", "w") as archive:
    archive.writestr(ZipInfo("Cliprush.html"), page.encode("utf-8"), compress_type=ZIP_DEFLATED)
