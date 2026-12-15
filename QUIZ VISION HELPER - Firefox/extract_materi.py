import json
from pathlib import Path
from pypdf import PdfReader

MATERI_DIR = Path(__file__).resolve().parent / "materi"
EXTRACTED_DIR = MATERI_DIR / "extracted"


def extract_pdf(pdf_path: Path, out_path: Path) -> int:
    reader = PdfReader(str(pdf_path))
    chunks = []
    for idx, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if text:
            chunks.append(f"[Page {idx}]\n{text}")
    content = "\n\n".join(chunks)
    out_path.write_text(content, encoding="utf-8")
    return len(content)


def main() -> None:
    MATERI_DIR.mkdir(parents=True, exist_ok=True)
    EXTRACTED_DIR.mkdir(parents=True, exist_ok=True)

    # Bersihkan hasil ekstraksi lama agar sinkron dengan isi folder materi/
    for old_file in EXTRACTED_DIR.glob("*.txt"):
        old_file.unlink()

    index_entries = []

    for path in sorted(MATERI_DIR.iterdir(), key=lambda p: p.name.lower()):
        if not path.is_file():
            continue
        ext = path.suffix.lower()
        if ext in {".txt", ".md"}:
            index_entries.append(path.name)
        elif ext == ".pdf":
            out_name = f"{path.stem}.txt"
            out_path = EXTRACTED_DIR / out_name
            chars = extract_pdf(path, out_path)
            if chars > 0:
                index_entries.append(f"extracted/{out_name}")
                print(f"Ekstrak {path.name} -> extracted/{out_name} ({chars:,} karakter)")
            else:
                print(f"Lewati {path.name} (tidak ada teks yang bisa diekstrak)")

    index_path = MATERI_DIR / "index.json"
    index_path.write_text(json.dumps(index_entries, indent=2), encoding="utf-8")
    print(f"\nBerhasil update materi/index.json ({len(index_entries)} file).")


if __name__ == "__main__":
    main()
