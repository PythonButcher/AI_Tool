"""Validation and inert metadata for approved workbook and RDL attachments."""

from dataclasses import dataclass
from datetime import date, time, timedelta
from hashlib import sha256
from io import BytesIO
from math import isfinite
import re
from typing import Annotated, Literal
from xml.etree import ElementTree
from xml.parsers import expat
from zipfile import BadZipFile, ZipFile

from openpyxl import load_workbook
from openpyxl.utils.cell import column_index_from_string, coordinate_from_string
from openpyxl.utils.exceptions import CellCoordinatesException, InvalidFileException
from pydantic import StringConstraints, model_validator

from .snapshots import Fingerprint, Id, Label, PortalError, ReleaseTarget, StrictModel


MIB = 1024 * 1024
FILE_LIMITS = {"excel": 8 * MIB, "rdl": MIB}
MEDIA_TYPES = {
    "excel": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "rdl": "text/xml",
}
EXTENSIONS = {"excel": ".xlsx", "rdl": ".rdl"}
RDL_NAMESPACE = "http://schemas.microsoft.com/sqlserver/reporting/2016/01/reportdefinition"
XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
WORKSHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
PREVIEW_ROWS = 200
PREVIEW_COLUMNS = 30
PREVIEW_SHEETS = 4
REPORT_REQUEST_LIMIT = 10 * MIB


class ReportPackage(StrictModel):
    title: Label
    scope_label: Label
    as_of: Annotated[str, StringConstraints(max_length=10)]
    source_app: Literal["devstream", "slipstream", "portal"]
    source_id: Id
    source_revision: Fingerprint
    snapshot_approval_id: Id | None = None

    @model_validator(mode="after")
    def validate_as_of(self):
        if date.fromisoformat(self.as_of).isoformat() != self.as_of:
            raise ValueError("Use a calendar date in YYYY-MM-DD")
        return self


class ReportReview(ReleaseTarget):
    package: ReportPackage


class ReportRelease(ReportReview):
    review_token: Fingerprint


@dataclass(frozen=True)
class ReportAsset:
    kind: str
    filename: str
    content: bytes
    metadata: dict

    def describe(self) -> dict:
        return {
            "asset_id": self.kind,
            "kind": self.kind,
            "filename": self.filename,
            "media_type": MEDIA_TYPES[self.kind],
            "byte_length": len(self.content),
            "sha256": sha256(self.content).hexdigest(),
        }


@dataclass(frozen=True)
class UploadedAsset:
    kind: str
    filename: str
    content: bytes

    def fingerprint(self) -> dict:
        return {"kind": self.kind, "filename": self.filename, "sha256": sha256(self.content).hexdigest()}

    def inspect(self) -> ReportAsset:
        return inspect_asset(self.kind, self.filename, self.content)


def _reject_xml(*_args):
    raise ValueError("Unsupported XML declaration or reference")


def _check_xml(content: bytes, visit=None) -> None:
    """Reject DTDs before expansion and bound parser depth and work."""
    parser = expat.ParserCreate(namespace_separator="}")
    parser.StartDoctypeDeclHandler = _reject_xml
    parser.EntityDeclHandler = _reject_xml
    parser.ExternalEntityRefHandler = _reject_xml
    parser.ProcessingInstructionHandler = _reject_xml
    depth = 0
    elements = 0

    def start(tag, attributes):
        nonlocal depth, elements
        depth += 1
        elements += 1
        if depth > 100 or elements > 400_000 or len(attributes) > 128:
            _reject_xml()
        if visit:
            visit(tag, attributes)

    def end(_tag):
        nonlocal depth
        depth -= 1

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.Parse(content, True)


def _rdl_metadata(content: bytes) -> dict:
    _check_xml(content)
    root = ElementTree.fromstring(content)
    prefix = f"{{{RDL_NAMESPACE}}}"
    sections = root.find(f"{prefix}ReportSections")
    if root.tag != f"{prefix}Report" or sections is None or not len(sections):
        raise ValueError("Expected an SSRS 2016 report with report sections")
    if any(section.tag != f"{prefix}ReportSection" or section.find(f"{prefix}Body") is None
           for section in sections):
        raise ValueError("Invalid report section")

    # This profile supports shared data source references only. Inline connection
    # properties can carry credentials directly or inside an expression.
    forbidden = {
        "code", "codemodules", "classes", "customreportitem", "connectionproperties",
        "connectstring", "username", "userid", "password", "credentials",
        "credentialretrieval", "datasourcecredentials", "securestorelookup",
    }
    for element in root.iter():
        names = [element.tag, *element.attrib]
        if any(name.split("}")[-1].casefold() in forbidden for name in names):
            raise ValueError("Unsupported connection or executable definition content")

    parameters = [
        element.get("Name", "") for element in root.findall(f"{prefix}ReportParameters/{prefix}ReportParameter")
    ]
    if (len(parameters) > 100 or len(set(parameters)) != len(parameters)
            or any(not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}", name) for name in parameters)):
        raise ValueError("Invalid report parameter name")
    return {"definition": {"schema_version": "2016", "parameter_names": parameters}}


def _check_workbook_archive(content: bytes) -> dict[str, tuple[int, int]]:
    def visit(tag, attrs):
        if tag.endswith("}Relationship") and attrs.get("TargetMode", "").casefold() == "external":
            _reject_xml()
        content_type = attrs.get("ContentType", "").casefold()
        if any(word in content_type for word in ("macroenabled", "macrosheet", "vba", "activex", "oleobject")):
            _reject_xml()

    dimensions = {}
    with ZipFile(BytesIO(content)) as book:
        entries = book.infolist()
        names = set(book.namelist())
        if (len(entries) > 250 or len(names) != len(entries)
                or sum(entry.file_size for entry in entries) > 32 * MIB):
            raise ValueError("Workbook archive exceeds limits")
        for entry in entries:
            name = entry.filename
            if (entry.flag_bits & 1 or entry.file_size > 12 * MIB or "\\" in name or ":" in name
                    or name.startswith("/") or ".." in name.split("/")
                    or any(part in name.casefold() for part in (
                        "vbaproject", "/activex/", "/embeddings/", "/externallinks/", "/macrosheets/",
                    ))):
                raise ValueError("Unsupported workbook archive entry")
            content_part = book.read(entry)
            if name.casefold().endswith((".xml", ".rels")):
                last_row = last_column = 0
                current_row = current_column = 0
                worksheet = False

                def inspect_part(tag, attrs):
                    nonlocal last_row, last_column, current_row, current_column, worksheet
                    visit(tag, attrs)
                    if tag == f"{WORKSHEET_NS}worksheet":
                        worksheet = True
                    if not worksheet:
                        return
                    if tag == f"{WORKSHEET_NS}row":
                        current_row = int(attrs.get("r", current_row + 1))
                        if not 1 <= current_row <= 1_048_576:
                            raise ValueError("Row reference exceeds workbook format limits")
                        current_column = 0
                    elif tag == f"{WORKSHEET_NS}c":
                        if "r" in attrs:
                            letters, row = coordinate_from_string(attrs["r"])
                            current_column = column_index_from_string(letters)
                        else:
                            row = current_row
                            current_column += 1
                        if not 1 <= row <= 1_048_576 or current_column > 16_384:
                            raise ValueError("Cell reference exceeds workbook format limits")
                        last_row = max(last_row, row)
                        last_column = max(last_column, current_column)

                _check_xml(content_part, inspect_part)
                if worksheet:
                    dimensions[name] = (last_row, last_column)
        types = ElementTree.fromstring(book.read("[Content_Types].xml"))
        if not any(item.get("PartName") == "/xl/workbook.xml" and item.get("ContentType") == XLSX_CONTENT_TYPE
                   for item in types):
            raise ValueError("Expected a macro-free workbook package")
    return dimensions


def _safe_cell(cell):
    value = cell.value
    if cell.data_type in {"f", "e"}:
        return None
    if isinstance(value, str):
        return value[:512]
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return value.total_seconds()
    if isinstance(value, float) and not isfinite(value):
        return None
    return value


def _workbook_metadata(content: bytes) -> dict:
    dimensions = _check_workbook_archive(content)
    book = load_workbook(BytesIO(content), read_only=True, data_only=False, keep_links=False)
    try:
        if not book.worksheets or len(book.worksheets) > 40:
            raise ValueError("Expected 1–40 workbook worksheets")
        summaries = []
        previews = 0
        for sheet in book.worksheets:
            summary = {"name": sheet.title, "row_count": None, "column_count": None, "rows": None}
            summaries.append(summary)
            if sheet.sheet_state != "visible" or previews == PREVIEW_SHEETS:
                continue
            # openpyxl resolves the worksheet's package relationship. Use that
            # same part for dimensions because workbook dimension hints can be stale.
            row_count, column_count = dimensions.get(sheet._worksheet_path, (0, 0))
            sheet.reset_dimensions()
            rows = [
                [_safe_cell(cell) for cell in row] for row in sheet.iter_rows(
                    max_row=min(row_count, PREVIEW_ROWS), max_col=min(column_count, PREVIEW_COLUMNS)
                )
            ] if row_count and column_count else []
            summary.update(
                row_count=row_count,
                column_count=column_count,
                rows=rows,
                truncated=row_count > PREVIEW_ROWS or column_count > PREVIEW_COLUMNS,
            )
            previews += 1
        return {"workbook": {"sheets": summaries}}
    finally:
        book.close()


def inspect_asset(kind: str, filename: str, content: bytes) -> ReportAsset:
    if not content or len(content) > FILE_LIMITS[kind]:
        raise PortalError(413, "asset_size_invalid", "The attachment is empty or exceeds the format limit.")
    if (not re.fullmatch(r"[\w][\w .()-]{0,119}", filename)
            or not filename.lower().endswith(EXTENSIONS[kind])):
        raise PortalError(422, "invalid_asset", "Use a safe filename with the expected extension.")
    try:
        metadata = _workbook_metadata(content) if kind == "excel" else _rdl_metadata(content)
    except (ValueError, TypeError, AttributeError, IndexError, RuntimeError, OverflowError, OSError,
            KeyError, SyntaxError, expat.ExpatError, BadZipFile, CellCoordinatesException, InvalidFileException) as exc:
        raise PortalError(422, "invalid_asset", "The attachment does not meet the supported format rules.") from exc
    return ReportAsset(kind, filename, content, metadata)
