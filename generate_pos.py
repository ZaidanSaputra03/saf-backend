#!/usr/bin/env python3
"""
generate_pos.py - Fill PoS Excel template with data and convert to PDF
Usage: python3 generate_pos.py '<json_data>' <output_pdf_path>
"""

import sys
import json
import os
import shutil
import subprocess
import tempfile
import openpyxl
import traceback
from datetime import datetime

def generate_pos(data, output_pdf_path):
    template_path = os.path.join(os.path.dirname(__file__), 'pos_template.xlsx')
    
    # Copy template ke tempfile
    with tempfile.NamedTemporaryFile(suffix='.xlsx', delete=False) as tmp:
        tmp_xlsx = tmp.name
    shutil.copy2(template_path, tmp_xlsx)

    wb = openpyxl.load_workbook(tmp_xlsx)
    ws = wb['Copy of PoS form 1']
    ws._images = []
    # ========================
    # HEADER INFO
    # ========================
    ws['I3'] = data.get('blockchain_tx_id', '')           # Unique Number / Batch ID
    ws['I5'] = data.get('place_and_date', '')        # Place and date of dispatch
    ws['I7'] = data.get('date_of_issuance', datetime.now().strftime('%d/%m/%Y'))

    # ========================
    # ORIGINAL CEF BATCH INFO
    # ========================
    ws['I13'] = data.get('production_datetime', '')  # Date of CEF production
    ws['I15'] = data.get('batch_ids', '')            # Original CEF batch number
    ws['I17'] = data.get('mass_kg', '')              # Mass of original CEF batch (mt)

    # ========================
    # RECIPIENT (supplier sudah hardcode di template)
    # ========================
    ws['O22'] = data.get('recipient_name', '')       # Recipient Name
    ws['O25'] = data.get('recipient_address_1', '')  # Recipient Address line 1
    ws['O26'] = data.get('recipient_address_2', '')  # Recipient Address line 2
    ws['O27'] = data.get('recipient_address_3', '')  # Recipient Address line 3
    ws['O31'] = data.get('contract_number', '')      # Contract Number

    # ========================
    # SECTION 1: GENERAL INFO
    # ========================
    ws['I37'] = data.get('type_of_product', '')      # Type of Product (e.g. HEFA-SPK)
    ws['I39'] = data.get('type_of_raw_material', '') # Type of Raw Material
    ws['I43'] = data.get('country_of_origin', '')    # Country of Origin
    ws['I45'] = data.get('quantity_mt', '')          # Quantity (mt)
    ws['I47'] = data.get('energy_content_mj', '')    # Energy content (MJ)

    # ========================
    # SECTION 2: SCOPE (checkbox via TRUE/FALSE)
    # Row 1: complies CORSIA criteria → Yes=TRUE (UCO certified)
    ws['AA51'] = True
    ws['AB51'] = False
    # Row 2: ISCC CORSIA PLUS → No
    ws['AA52'] = False
    ws['AB52'] = True
    # Row 3: LUC risk approach → No
    ws['AA53'] = False
    ws['AB53'] = True
    # Row 4: waste/residue/by-product → Yes (UCO = used cooking oil = waste)
    ws['AA54'] = True
    ws['AB54'] = False

    # ========================
    # SECTION 3: LIFE CYCLE (default values, sudah ada di template)
    # Use default → Yes
    ws['AA57'] = True
    ws['AB57'] = False
    
    from openpyxl.drawing.image import Image as XLImage
    from openpyxl.drawing.spreadsheet_drawing import OneCellAnchor, AnchorMarker
    from PIL import Image as PILImage
    import io

    logo_path = os.path.join(os.path.dirname(__file__), 'ISCC_Logo.png')
    if os.path.exists(logo_path):
        pil_img = PILImage.open(logo_path).convert('RGBA')
        target_w = int(600000 / 9525)
        target_h = int(340000 / 9525)
        pil_img = pil_img.resize((target_w, target_h), PILImage.LANCZOS)

        img_bytes = io.BytesIO()
        pil_img.save(img_bytes, format='PNG')
        img_bytes.seek(0)

        xl_img = XLImage(img_bytes)
        anchor = OneCellAnchor()
        anchor._from = AnchorMarker(col=20, colOff=200000, row=2, rowOff=170000)
        anchor.to = AnchorMarker (col=23, colOff=200000, row=2, rowOff=50000)
        anchor.ext.cx = 600000
        anchor.ext.cy = 340000
        xl_img.anchor = anchor
        ws.add_image(xl_img)

    wb.save(tmp_xlsx)


    # Convert xlsx → pdf via LibreOffice
    tmp_dir = os.path.dirname(tmp_xlsx)
    result = subprocess.run(
        ['libreoffice', '--headless', '--convert-to', 'pdf', '--outdir', tmp_dir, tmp_xlsx],
        capture_output=True, text=True, timeout=60
    )

    if result.returncode != 0:
        raise Exception(f"LibreOffice error: {result.stderr}")

    # Cari file PDF yang di-generate
    tmp_pdf = tmp_xlsx.replace('.xlsx', '.pdf')
    if not os.path.exists(tmp_pdf):
        raise Exception(f"PDF tidak ditemukan: {tmp_pdf}")

    # Pindahkan ke output path
    shutil.move(tmp_pdf, output_pdf_path)
    os.unlink(tmp_xlsx)

    return output_pdf_path

if __name__ == '__main__':
    if len(sys.argv) < 3:
        print(json.dumps({'error': 'Usage: generate_pos.py <json_data> <output_pdf_path>'}))
        sys.exit(1)

    try:
        data = json.loads(sys.argv[1])
        output_path = sys.argv[2]
        result = generate_pos(data, output_path)
        print(json.dumps({'success': True, 'output': result}))
    except Exception as e:
        print(json.dumps({
            "error": str(e),
            "trace": traceback.format_exc()
        }))
        sys.exit(1)
