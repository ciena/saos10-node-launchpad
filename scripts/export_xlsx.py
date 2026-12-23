import openpyxl, csv, json, re, warnings, os, sys
warnings.filterwarnings("ignore")
src = sys.argv[1]; out = sys.argv[2]
wbf = openpyxl.load_workbook(src)                 # formulas
wbv = openpyxl.load_workbook(src, data_only=True) # cached values
def slug(s): return re.sub(r'[^A-Za-z0-9]+','-',s).strip('-')
manifest = {}
for ws in wbf.worksheets:
    wv = wbv[ws.title]; s = slug(ws.title)
    with open(f"{out}/{s}.values.csv","w",newline="") as f:
        w=csv.writer(f)
        for row in wv.iter_rows(values_only=True): w.writerow(["" if v is None else v for v in row])
    cells=[]
    for row in ws.iter_rows():
        for c in row:
            v=c.value; vv=wv[c.coordinate].value
            fill = c.fill.fgColor.rgb if c.fill and c.fill.fill_type=="solid" else None
            if fill is not None and not isinstance(fill,str): fill=f"theme{c.fill.fgColor.theme}{'+%.2f'%c.fill.fgColor.tint if c.fill.fgColor.tint else ''}"
            fc = c.font.color.rgb if c.font and c.font.color is not None else None
            if fc is not None and not isinstance(fc,str): fc=f"theme{c.font.color.theme}"
            if v is None and fill is None: continue
            cells.append({"cell":c.coordinate,"formula":v if isinstance(v,str) and v.startswith("=") else None,
              "value":vv if not isinstance(vv,(int,float,str,bool,type(None))) and vv is not None else vv,
              "fill":fill,"bold":bool(c.font.b),"italic":bool(c.font.i),"font_color":fc,"size":c.font.sz,"comment":c.comment.text if c.comment else None})
    with open(f"{out}/{s}.cells.json","w") as f: json.dump(cells,f,indent=1,default=str)
    with open(f"{out}/{s}.formulas.csv","w",newline="") as f:
        w=csv.writer(f); w.writerow(["cell","formula","cached_value"])
        for c in cells:
            if c["formula"]: w.writerow([c["cell"],c["formula"],c["value"]])
    dv=[{"sqref":str(d.sqref),"type":d.type,"formula1":d.formula1,"formula2":d.formula2,"prompt":d.prompt,"error":d.error} for d in ws.data_validations.dataValidation]
    cf=[]
    for rng, rules in ws.conditional_formatting._cf_rules.items():
        for r in rules:
            fill=None
            try: fill=r.dxf.fill.fgColor.rgb if r.dxf and r.dxf.fill else None
            except Exception: pass
            cf.append({"range":str(rng.sqref),"type":r.type,"operator":r.operator,"formula":r.formula,"dxf_fill":str(fill)})
    meta={"title":ws.title,"dims":ws.dimensions,"merged":[str(m) for m in ws.merged_cells.ranges],"data_validations":dv,"conditional_formatting":cf,
          "col_widths":{k:v.width for k,v in ws.column_dimensions.items() if v.width},"images":len(ws._images)}
    with open(f"{out}/{s}.meta.json","w") as f: json.dump(meta,f,indent=1,default=str)
    for i,img in enumerate(ws._images):
        ext = img.format or "png"
        a = img.anchor._from
        with open(f"{out}/{s}.img{i}_{openpyxl.utils.get_column_letter(a.col+1)}{a.row+1}.{ext}","wb") as f: f.write(img._data())
    manifest[ws.title]={"slug":s,"cells":len(cells),"formulas":sum(1 for c in cells if c["formula"]),"dv":len(dv),"cf":len(cf)}
json.dump({"defined_names":{k:v.attr_text for k,v in wbf.defined_names.items()},"sheets":manifest},open(f"{out}/_manifest.json","w"),indent=1)
print(json.dumps(manifest,indent=1))
