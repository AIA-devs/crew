import base64, sys
import os
from pathlib import Path
D=Path(__file__).resolve().parent.parent; R=D.parent.parent.parent; W=Path(sys.argv[1]); FONTS=os.environ['FONTS']
uri=lambda p:'data:image/svg+xml;base64,'+base64.b64encode(Path(p).read_bytes()).decode()
from geo import smooth,d as pd
MASK='data:image/svg+xml;base64,'+base64.b64encode(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" preserveAspectRatio="none"><path d="{pd(smooth(0,0,1024))}"/></svg>'.encode()).decode()
base=f"@font-face{{font-family:O;src:url({FONTS}/onest.ttf);font-weight:100 900}}*{{box-sizing:border-box;margin:0}}body{{font-family:O;-webkit-font-smoothing:antialiased}}.ic{{-webkit-mask:url({MASK}) center/100% 100% no-repeat;display:block}}"
dirs=[('1-voice','Голос'),('2-crewneck','Тельняшка'),('3-knot','Узел'),('4-mobile','Мобиль'),('5-flags','Флаги'),('6-letters','Буквы')]
rows=''
for i,(d,n) in enumerate(dirs,1):
    u=lambda f:uri(D/d/f)
    big,sm=u('app-icon.svg'),u('app-icon-small.svg')
    rows+=f'''<section><img class="ic big" src="{big}"><div class=c><h2><i>{i}</i>{n}</h2><div class=p><div class=l><img src="{u('logo.svg')}"></div><div class=k><img src="{u('logo-dark.svg')}"></div></div><div class=s><img class=ic style="width:32px" src="{sm}"><img class=ic style="width:24px" src="{sm}"><img class=ic style="width:16px" src="{sm}"><span></span><div class="m l"><img src="{u('mark-mono.svg')}"></div><div class="m k"><img src="{u('mark-mono-dark.svg')}"></div></div></div></section>'''
(W/'overview.html').write_text(f'''<meta charset=utf8><style>{base}body{{width:430px;background:#E3E3E7;padding:14px 14px 0}}section{{display:flex;gap:14px;background:#F1F1F4;border-radius:20px;padding:12px;margin-bottom:10px;align-items:center}}.big{{width:142px;height:142px;flex:none}}.c{{flex:1;min-width:0}}h2{{font-size:19px;font-weight:700;letter-spacing:-.3px;color:#14141C;line-height:22px;margin-bottom:8px}}h2 i{{font-style:normal;color:#9A9AA6;margin-right:7px}}.p{{display:grid;grid-template-columns:1fr 1fr;gap:8px}}.p>div{{height:62px;border-radius:12px;display:flex;align-items:center;justify-content:center;padding:0 12px}}.p img{{width:100%;max-height:30px}}.l{{background:#fff}}.k{{background:#14141C}}.s{{display:flex;align-items:center;gap:7px;margin-top:10px;height:40px}}.s span{{flex:1}}.m{{flex:none;width:40px;height:40px;border-radius:10px;display:flex;align-items:center;justify-content:center}}.m img{{width:26px;height:26px}}</style>{rows}''')
S=lambda b,c:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'+(f'<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="{b[0]}"/><stop offset="1" stop-color="{b[1]}"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/>' if isinstance(b,tuple) else f'<rect width="64" height="64" fill="{b}"/>')+c+'</svg>'
G={
'Календарь':S('#fff','<text x="32" y="18" font-family="Arial" font-weight="700" font-size="10" fill="#FF3B30" text-anchor="middle">СРЕДА</text><text x="32" y="52" font-family="Arial" font-size="36" fill="#111" text-anchor="middle">23</text>'),
'Погода':S(('#2F7DE1','#7CC0F5'),'<circle cx="24" cy="25" r="10" fill="#FFD43B"/><path d="M22 46a9 9 0 0 1 1-18 13 13 0 0 1 24 4 7 7 0 0 1 0 14z" fill="#fff"/>'),
'Камера':S(('#E9E9EC','#CFCFD4'),'<path d="M12 23q0-4 4-4h7l3-5h12l3 5h7q4 0 4 4v22q0 4-4 4H16q-4 0-4-4z" fill="#2C2C30"/><circle cx="32" cy="33" r="10" fill="#E3E3E6"/><circle cx="32" cy="33" r="6.500" fill="#2C2C30"/>'),
'Карты':S('#E9F0DC','<path d="M0 40 64 10V0H0z" fill="#BFE3A6"/><path d="M-2 52 66 20" stroke="#fff" stroke-width="9"/><path d="M20 66 42-2" stroke="#FFD25A" stroke-width="8"/><path d="M44 66 66 40v26z" fill="#9CCBF2"/><circle cx="33" cy="33" r="8" fill="#2F7DE1" stroke="#fff" stroke-width="3"/>'),
'Заметки':S('#fff','<rect width="64" height="17" fill="#FFCC2F"/><path d="M10 29h44M10 39h44M10 49h28" stroke="#C9C9CE" stroke-width="2.500"/>'),
'Часы':S('#0C0C0E','<circle cx="32" cy="32" r="24" fill="#fff"/><path d="M32 33V17M32 33l10 6" stroke="#111" stroke-width="3" stroke-linecap="round"/><path d="M32 33 22 46" stroke="#FF9500" stroke-width="1.500"/>'),
'Музыка':S(('#FF5E74','#F5233F'),'<path d="M25 45V19l21-4v25" fill="none" stroke="#fff" stroke-width="4"/><ellipse cx="20.500" cy="45" rx="6.500" ry="5" fill="#fff"/><ellipse cx="41.500" cy="40" rx="6.500" ry="5" fill="#fff"/>'),
'Файлы':S('#fff','<path d="M10 18q0-4 4-4h11l5 5h20q4 0 4 4v23q0 4-4 4H14q-4 0-4-4z" fill="#3AA0F7"/><path d="M10 27h44v19q0 4-4 4H14q-4 0-4-4z" fill="#69BBFB"/>'),
'Настройки':S(('#9B9BA1','#6C6C72'),'<circle cx="32" cy="32" r="17" fill="none" stroke="#EDEDF0" stroke-width="7" stroke-dasharray="6.600 4.080"/><circle cx="32" cy="32" r="14" fill="none" stroke="#EDEDF0" stroke-width="4"/><circle cx="32" cy="32" r="4" fill="#EDEDF0"/>'),
'Калькулятор':S('#1B1B1E',''.join(f'<circle cx="{17+15*x}" cy="{17+15*y}" r="5.600" fill="{"#FF9F0A" if x==2 else "#8E8E93" if y==0 else "#4A4A4F"}"/>' for x in range(3) for y in range(3))),
'Книги':S(('#FFA62B','#FF7A00'),'<path d="M32 20c-6-5-14-5-20-3v28c6-2 14-2 20 3 6-5 14-5 20-3V17c-6-2-14-2-20 3z" fill="#fff"/><path d="M32 20v28" stroke="#FF8A10" stroke-width="2"/>'),
'Кошелёк':S('#19191C','<rect x="11" y="15" width="42" height="24" rx="4" fill="#4AA3F0"/><rect x="11" y="21" width="42" height="24" rx="4" fill="#FFC93C"/><rect x="11" y="27" width="42" height="24" rx="4" fill="#52C26B"/><path d="M11 36h12q3 6 9 6t9-6h12v14H11z" fill="#E9E9EC"/>'),
'Здоровье':S('#fff','<path transform="translate(-24.700 6.500) scale(1.35)" d="M42 30c-9-7-13-10-13-15a7 7 0 0 1 13-3 7 7 0 0 1 13 3c0 5-4 8-13 15z" fill="#FF2D55"/>'),
'Телефон':S(('#6BE675','#22C04A'),'<path d="M21 14c2-1 4 0 5 2l3 6c1 2 0 3-1 4l-3 3c2 5 6 9 11 11l3-3c1-1 2-2 4-1l6 3c2 1 3 3 2 5-1 4-5 7-9 6C28 48 16 36 14 23c0-4 3-8 7-9z" fill="#fff"/>'),
'Почта':S(('#4DB4FF','#1673F5'),'<rect x="11" y="18" width="42" height="29" rx="5" fill="#fff"/><path d="m13 21 19 15 19-15" fill="none" stroke="#1F7DF5" stroke-width="2.500"/>'),
'Браузер':S('#fff','<circle cx="32" cy="32" r="25" fill="#2F8DF5"/><path d="M45 19 36 36 28 28z" fill="#FF4438"/><path d="M19 45 28 28l8 8z" fill="#fff"/>'),
'Сообщения':S(('#6BE675','#22C04A'),'<path d="M32 14c12 0 21 7 21 17s-9 17-21 17c-2 0-5 0-7-1-3 2-6 3-9 3 2-2 3-4 3-6-5-3-8-8-8-13 0-10 9-17 21-17z" fill="#fff"/>')}

su=lambda s:'data:image/svg+xml;base64,'+base64.b64encode(s.encode()).decode()
ic=lambda n:(su(G[n]),n)
cr=lambda i:(uri(D/dirs[i-1][0]/'app-icon.svg'),f'{i} {dirs[i-1][1]}')
now=('data:image/png;base64,'+base64.b64encode((R/'ios/App/Assets.xcassets/AppIcon.appiconset/app-icon-1024.png').read_bytes()).decode(),'Сейчас')
grid=[ic('Календарь'),cr(1),ic('Погода'),ic('Камера'),
ic('Карты'),ic('Заметки'),cr(2),ic('Часы'),
cr(3),ic('Музыка'),ic('Файлы'),cr(4),
ic('Настройки'),now,ic('Калькулятор'),ic('Книги'),
cr(5),ic('Кошелёк'),cr(6),ic('Здоровье')]
dock=[ic(n) for n in('Телефон','Почта','Браузер','Сообщения')]
cell=lambda t:f'<div class=a><img class=ic src="{t[0]}"><b>{t[1]}</b></div>'
wall={'d':'radial-gradient(120% 70% at 20% 0,#39507A,transparent),radial-gradient(90% 60% at 100% 60%,#5B4A78,transparent),linear-gradient(#1B2740,#141726)','w':'radial-gradient(120% 70% at 10% 0,#CFE0EE,transparent),radial-gradient(90% 60% at 100% 70%,#E6D3D0,transparent),linear-gradient(#DDE5EC,#C9CFDA)'}
bar=lambda c:f'<div class=st style="color:{c}"><span>9:41</span><svg width="66" height="13" viewBox="0 0 66 13" fill="{c}"><rect y="8" width="3" height="4" rx="1"/><rect x="5" y="6" width="3" height="6" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/><rect x="38" y=".5" width="23" height="11" rx="3.500" fill="none" stroke="{c}"/><rect x="40" y="2.500" width="19" height="7" rx="2"/><rect x="62.500" y="4" width="1.500" height="4" rx=".7"/></svg></div>'
phone=lambda m:f'<div class="ph {m}" style="background:{wall[m]}">{bar("#fff" if m=="d" else "#14141c")}<div class=g>{"".join(map(cell,grid))}</div><div class=dk>{"".join(map(cell,dock))}</div></div>'
for hf,mode in(('home.html','d'),('home-light.html','w')):(W/hf).write_text(f'''<meta charset=utf8><style>{base}body{{width:430px}}.ph{{width:430px;height:760px;padding:18px 24px;position:relative}}.st{{display:flex;justify-content:space-between;align-items:center;font-weight:600;font-size:16px;padding:0 14px 26px}}.g{{display:grid;grid-template-columns:repeat(4,1fr);row-gap:20px}}.a{{text-align:center}}.a img{{width:64px;height:64px;margin:0 auto 5px}}.a b{{font-weight:500;font-size:11.5px;color:#fff;white-space:nowrap}}.w .a b{{color:#14141c}}.dk{{position:absolute;left:12px;right:12px;bottom:12px;border-radius:34px;background:rgba(255,255,255,.22);display:grid;grid-template-columns:repeat(4,1fr);padding:15px 12px}}.w .dk{{background:rgba(255,255,255,.5)}}.dk b{{display:none}}.dk img{{margin:0 auto}}</style>{phone(mode)}''')
A=R/'web/src/brand/art'
birds=[('heartbit','Дом','Записал вас на четверг'),('recapp','Запуск','Сборка готова, посмотрите'),('rvn','Учёба','Нашёл три варианта')]
tabs=lambda m:''.join(f'<div class="tab{" on" if i==0 else ""}"><img class=ic src="{uri(D/d/"app-icon-small.svg")}"><span>Crew</span></div>' for i,(d,_) in enumerate(dirs))
docki=[ic('Почта'),ic('Браузер')]+[cr(i) for i in range(1,7)]+[ic('Музыка'),ic('Заметки')]
dk=lambda m:f'<div class="desk" style="background:{wall[m]}"><div class=mdock>{"".join(f"<img class=ic src={chr(34)}{t[0]}{chr(34)}>" for t in docki)}</div></div>'
def app(d,m):
    li=''.join(f'<div class=ch><img src="{uri(A/(b+"-avatar.svg"))}"><div><b>{n}</b><p>{t}</p></div></div>' for b,n,t in birds)
    return f'<div class="app {m}"><img class=lg src="{uri(D/d/("logo-dark.svg" if m=="k" else "logo.svg"))}">{li}</div>'
note=''.join(f'<div class=nt><img class=ic src="{uri(D/d/"app-icon-small.svg")}"><div><b>Запуск</b><p>Нужен ваш ответ</p></div></div>' for d,_ in dirs)
(W/'use.html').write_text(f'''<meta charset=utf8><style>{base}body{{width:430px;background:#F1F1F4}}.desk{{padding:26px 6px 14px}}.mdock{{display:flex;justify-content:center;gap:4px;background:rgba(255,255,255,.28);border-radius:18px;padding:7px 8px}}.mdock img{{width:35px}}.tabs{{display:flex;gap:3px;padding:8px 8px 0}}.tab{{flex:1;display:flex;gap:5px;align-items:center;font-size:11px;padding:7px 6px;border-radius:8px 8px 0 0}}.tab img{{width:16px}}.tl{{background:#DFE1E6}}.tl .on{{background:#fff}}.td{{background:#202127;color:#ddd}}.td .on{{background:#3a3b44}}.nts{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:12px}}.nt{{display:flex;gap:9px;background:#fff;border-radius:14px;padding:9px;font-size:12px;align-items:center}}.nt img{{width:32px}}p{{color:#80808c;font-size:10.5px;margin-top:1px}}.apps{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:0 12px 12px}}.app{{background:#fff;border-radius:14px;padding:12px 10px 4px}}.app.k{{background:#17171C;color:#fff}}.lg{{height:26px;display:block;margin-bottom:10px}}.ch{{display:flex;gap:9px;align-items:center;font-size:12px;padding:5px 0}}.ch img{{width:34px;height:34px}}.ch p{{white-space:nowrap}}</style>{dk("d")}{dk("w")}<div class="tabs tl">{tabs(0)}</div><div class="tabs td">{tabs(1)}</div><div class=nts>{note}</div><div class=apps>{"".join(app(d,"l" if i%4 in(0,3) else "k") for i,(d,_) in enumerate(dirs))}</div>''')
