"""Read values and cell coordinates from an uploaded Excel workbook."""

import datetime as dt
import io
import json
import re
import sys
import zipfile
from decimal import Decimal


def validate_archive(content):
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        entries = archive.infolist()
        if len(entries) > 400 or sum(item.file_size for item in entries) > 32 * 1024 * 1024:
            raise ValueError("El contenido interno del Excel es demasiado grande.")
        if "[Content_Types].xml" not in archive.namelist():
            raise ValueError("El archivo debe ser un libro .xlsx.")
        for entry in entries:
            name = entry.filename.lower()
            if name.endswith("vbaproject.bin"):
                raise ValueError("Guarda el libro como .xlsx sin macros.")
            if name.endswith((".xml", ".rels")):
                markup = archive.read(entry).decode("utf-8-sig")
                if "<!DOCTYPE" in markup or "<!ENTITY" in markup or "\0" in markup:
                    raise ValueError("El libro contiene definiciones XML no admitidas.")


def cell_value(cell):
    value = cell.value
    if value is None:
        return None
    if isinstance(value, dt.datetime):
        return value.date().isoformat()
    if isinstance(value, dt.date):
        return value.isoformat()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if re.fullmatch(r"0{2,20}", cell.number_format) and isinstance(value, int) and value >= 0:
            return str(value).zfill(len(cell.number_format))
        if "%" in cell.number_format:
            return f"{Decimal(str(value)) * 100:f}%"
        return f"{Decimal(str(value)):f}"
    return str(value).strip()


def read_workbook(content, load_workbook):
    validate_archive(content)
    workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True, keep_links=False)
    try:
        if len(workbook.worksheets) > 20:
            raise ValueError("Selecciona un libro de hasta 20 hojas.")
        sheets = []
        total = 0
        for sheet in workbook.worksheets:
            sheet.reset_dimensions()
            header = None
            rows = []
            for line, entry in enumerate(sheet.iter_rows(), start=1):
                if line > 10000:
                    raise ValueError("El libro admite hasta 10.000 filas por hoja.")
                values = [cell_value(cell) for cell in entry]
                while values and values[-1] in (None, ""):
                    values.pop()
                if not values:
                    continue
                if len(values) > 80:
                    raise ValueError("El libro admite hasta 80 columnas por hoja.")
                if any(value and len(value) > 2000 for value in values):
                    raise ValueError("El libro contiene una celda de más de 2.000 caracteres.")
                if header is None:
                    header = {"line": line, "values": values}
                else:
                    rows.append({"line": line, "values": values})
                    total += 1
                    if total > 10000:
                        raise ValueError("El libro admite hasta 10.000 filas de datos en total.")
            if header:
                sheets.append({"name": sheet.title, "header": header, "rows": rows})
        if not sheets:
            raise ValueError("El libro está vacío.")
        return {"sheets": sheets}
    finally:
        workbook.close()


def main():
    try:
        from openpyxl import load_workbook
    except ImportError:
        return {"error": "Instala openpyxl en el Python de Green Intelligence para importar Excel.", "unavailable": True}
    try:
        return read_workbook(sys.stdin.buffer.read(), load_workbook)
    except (zipfile.BadZipFile, KeyError, UnicodeError):
        return {"error": "El archivo no es un libro .xlsx válido."}
    except ValueError as error:
        return {"error": str(error)}


if __name__ == "__main__":
    sys.stdout.buffer.write(json.dumps(main(), ensure_ascii=False).encode("utf-8"))
