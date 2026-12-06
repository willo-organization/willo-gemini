"""Genera manual-de-marca-willo.html (A4 apaisado). Los colores, contrastes y simulaciones se calculan aquí.
Uso: python generar_manual.py  y después imprimir a PDF."""
import pathlib, re

AQUI = pathlib.Path(__file__).parent
LOGO = AQUI.parent / "logo"


def logo(nombre):
    s = (LOGO / nombre).read_text(encoding="utf-8")
    return re.sub(r"<title>.*?</title>", "", s)


# ---------- Color ----------
PALETA = [  # nombre, hex, rol, uso
    ("Salvia Willo", "#6A8059", "Color del símbolo y del icono de la app. La firma de la marca.", "Símbolo"),
    ("Verde bosque", "#3E5A34", "Wordmark, titulares y botón principal.", "20–25 %"),
    ("Noche", "#0E140D", "Portadas, presentaciones a bancos y modo oscuro.", "Puntual"),
    ("Papel", "#F5F7F0", "Fondo de páginas y pantallas.", "~60 %"),
    ("Salvia clara", "#D3DFC8", "Tarjetas, paneles y zonas de apoyo.", "~10 %"),
    ("Tinta", "#1E2A1B", "Texto principal.", "Texto"),
    ("Gris verdoso", "#4A5745", "Texto secundario y bordes de campos.", "Texto"),
]
ACENTOS = [
    ("Miel", "#E9A23B", "Atención"),
    ("Coral", "#E0735A", "Riesgo, posible estafa"),
    ("Cielo", "#9CC3E0", "Información, Noa hablando"),
]


def rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def cmyk(h):
    r, g, b = (v / 255 for v in rgb(h))
    k = 1 - max(r, g, b)
    if k >= 1:
        return (0, 0, 0, 100)
    return tuple(round(100 * v) for v in ((1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k))


def lin(c):
    c /= 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def luminancia(h):
    r, g, b = (lin(v) for v in rgb(h))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contraste(a, b):
    la, lb = sorted((luminancia(a), luminancia(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def deuteranopia(h):
    """Simulación de Machado et al. (2009), severidad 1."""
    r, g, b = (lin(v) for v in rgb(h))
    m = ((0.367322, 0.860646, -0.227968), (0.280085, 0.672501, 0.047413), (-0.011820, 0.042940, 0.968881))
    out = []
    for fila in m:
        v = max(0.0, min(1.0, fila[0] * r + fila[1] * g + fila[2] * b))
        v = 12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055
        out.append(round(v * 255))
    return "#%02X%02X%02X" % tuple(out)


def nivel(c, grande=False):
    if c >= 7:
        return "AAA"
    if c >= 4.5:
        return "AA" + (" · AAA grande" if c >= 4.5 and grande else "")
    if c >= 3:
        return "AA grande y gráficos"
    return "No apto"


PARES = [  # texto/elemento, fondo, descripción
    ("#1E2A1B", "#F5F7F0", "Tinta sobre papel"),
    ("#4A5745", "#F5F7F0", "Gris verdoso sobre papel"),
    ("#3E5A34", "#F5F7F0", "Verde bosque sobre papel"),
    ("#F4F5EF", "#3E5A34", "Crema sobre verde bosque"),
    ("#F4F5EF", "#0E140D", "Crema sobre noche"),
    ("#1E2A1B", "#D3DFC8", "Tinta sobre salvia clara"),
    ("#FFFFFF", "#6A8059", "Blanco sobre salvia Willo (icono)"),
    ("#6A8059", "#F5F7F0", "Salvia Willo sobre papel (símbolo)"),
    ("#1E2A1B", "#E9A23B", "Tinta sobre miel"),
    ("#1E2A1B", "#E0735A", "Tinta sobre coral"),
    ("#E9A23B", "#F5F7F0", "Miel como texto sobre papel"),
]


def fmt(c):
    return f"{c:.1f}".replace(".", ",") + ":1"


# ---------- Páginas ----------
paginas = []


def pagina(contenido, clase="", numero=True):
    n = len(paginas) + 1
    pie = f'<footer class="pie"><span>Willo · Manual de marca</span><span>{n:02d}</span></footer>' if numero else ""
    paginas.append(f'<section class="hoja {clase}">{contenido}{pie}</section>')


def cabecera(seccion, titulo, entradilla=""):
    e = f'<p class="entradilla">{entradilla}</p>' if entradilla else ""
    return f'<p class="seccion">{seccion}</p><h2>{titulo}</h2>{e}'


# 1. Portada
pagina(f'''
<div class="portada-simbolo">{logo("willo-simbolo-salvia.svg")}</div>
<div class="portada-texto">
  <div class="portada-wm">{logo("willo-wordmark-blanco.svg")}</div>
  <h1>Manual de marca</h1>
  <p>Versión 1.0 · Diciembre de 2026</p>
</div>
<p class="portada-lema">Te lo explico. Tú decides.</p>
''', "portada", numero=False)

# 2. Índice
indice = ["Esencia de la marca", "El símbolo", "Construcción", "Versiones del logo", "Área de respeto y tamaños",
          "Color del logo", "Usos incorrectos", "Paleta de color", "Contraste y accesibilidad", "Tipografía", "Tipografía en la app",
          "Tono de voz", "Elementos gráficos", "Fotografía", "Aplicaciones", "Lo que nunca hacemos"]
items = "".join(f'<li><span>{i + 3:02d}</span>{t}</li>' for i, t in enumerate(indice))
pagina(f'''
<div class="dos centro">
  <div>
    {cabecera("Índice", "Cómo usar este manual")}
    <p class="texto">Este manual define cómo se ve y cómo habla Willo. Sirve para el equipo, para quien diseñe con nosotros
    y para los bancos que integran Willo con su marca. Si una pieza duda entre dos opciones, gana la que se entienda mejor.</p>
    <p class="texto">Los archivos del logo están en la carpeta <b>marca/logo</b>: SVG para web e imprenta y PNG para presentaciones.</p>
  </div>
  <ol class="indice">{items}</ol>
</div>''')

# 3. Esencia
pagina(f'''
{cabecera("01 · Esencia de la marca", "Entender tu dinero no debería depender de otra persona.")}
<div class="tres">
  <div class="tarjeta"><p class="et">Propósito</p><p>Que cualquier persona pueda entender y decidir sobre su dinero, aunque la app de su banco se le haga difícil.</p></div>
  <div class="tarjeta"><p class="et">Para quién</p><p>Personas mayores, nuestro usuario principal, y personas con discapacidad intelectual, nuestro usuario de diseño. Paga el banco.</p></div>
  <div class="tarjeta"><p class="et">Posicionamiento para bancos</p><p>Willo hace tu app comprensible para tus clientes mayores: voz, lectura fácil y avisos de fraude, con tu marca.</p></div>
</div>
<div class="dos" style="margin-top:7mm">
  <div>
    <p class="et">Personalidad</p>
    <p class="texto"><b>Sabio</b> como arquetipo principal y <b>Cuidador</b> como secundario. El sabio aporta competencia, que es lo que compra el banco; el cuidador aporta calidez, que es lo que siente la persona. Nuestra referencia es el empleado de sucursal de toda la vida: sabe, explica y no decide por ti.</p>
    <p class="et" style="margin-top:5mm">Lemas</p>
    <p class="texto"><span class="lema">Te lo explico. Tú decides.</span> Lema de producto, para las personas.<br>
    <span class="lema">Tu voluntad, tu dinero.</span> Lema institucional, para entidades e instituciones.</p>
  </div>
  <div class="atributos">
    <div><b>Claro</b><span>Una idea cada vez, con palabras de casa.</span></div>
    <div><b>Sereno</b><span>Sin prisa, sin alarmas, sin exclamaciones.</span></div>
    <div><b>Respetuoso</b><span>Trato adulto. La decisión es de la persona.</span></div>
    <div><b>Fiable</b><span>Las cifras las calcula el código, no la IA.</span></div>
  </div>
</div>''')

# 4. Símbolo
pagina(f'''
<div class="dos centro">
  <div class="icono-grande">{logo("willo-icono-app.svg")}</div>
  <div>
    {cabecera("02 · El símbolo", "Una persona con los brazos abiertos.")}
    <p class="texto">El símbolo une la <b>w</b> de Willo con una figura humana: la cabeza en el centro y los brazos abiertos. Transmite acogida y libertad, no protección que controla. La persona está en el centro y nadie la sujeta.</p>
    <p class="et" style="margin-top:5mm">Qué hemos mejorado del logo original</p>
    <ul class="lista">
      <li>Vectorizado: se ve nítido a cualquier tamaño, del favicon a una lona.</li>
      <li>Simetría exacta y centrado óptico en su espacio.</li>
      <li>Cabeza algo más pequeña: la figura se lee adulta, no infantil.</li>
      <li>Más aire entre la cabeza y el arco central: se distingue mejor a tamaño pequeño.</li>
      <li>Medidas redondas en función del trazo: se puede reconstruir con una cuadrícula.</li>
      <li>Versión pequeña con trazo más grueso para 32 px o menos.</li>
    </ul>
  </div>
</div>''')

# 5. Construcción
import sys
sys.path.insert(0, str(AQUI.parent))
from generar_marca import medidas, trazo_w  # misma geometría que los archivos del logo
M = medidas(); S = M["S"]; X0, Y0 = M["x0"], M["y0"]; CX, CY, R = M["cabeza"]; W_D = trazo_w(M)
def cota_h(x1, x2, y, texto, color="#1E2A1B"):
    return (f'<line x1="{x1}" y1="{y}" x2="{x2}" y2="{y}" stroke="{color}" stroke-width="1"/>'
            f'<line x1="{x1}" y1="{y - 4}" x2="{x1}" y2="{y + 4}" stroke="{color}"/><line x1="{x2}" y1="{y - 4}" x2="{x2}" y2="{y + 4}" stroke="{color}"/>'
            f'<text x="{(x1 + x2) / 2}" y="{y - 6}" text-anchor="middle" fill="{color}">{texto}</text>')
def cota_v(x, y1, y2, texto, color="#1E2A1B", lado=1):
    return (f'<line x1="{x}" y1="{y1}" x2="{x}" y2="{y2}" stroke="{color}" stroke-width="1"/>'
            f'<line x1="{x - 4}" y1="{y1}" x2="{x + 4}" y2="{y1}" stroke="{color}"/><line x1="{x - 4}" y1="{y2}" x2="{x + 4}" y2="{y2}" stroke="{color}"/>'
            f'<text x="{x + 7 * lado}" y="{(y1 + y2) / 2 + 4}" text-anchor="{"start" if lado > 0 else "end"}" fill="{color}">{texto}</text>')
rejilla = "".join(f'<line x1="{X0 + i * S}" y1="{Y0 - 10}" x2="{X0 + i * S}" y2="{Y0 + 5 * S + 10}"/>' for i in range(8)) + \
          "".join(f'<line x1="{X0 - 10}" y1="{Y0 + j * S}" x2="{X0 + 7 * S + 10}" y2="{Y0 + j * S}"/>' for j in range(6))
xs = M["xs"]
guia = f"""<svg viewBox="{X0 - 70} {Y0 - 52} {7 * S + 150} {5 * S + 110}" class="construccion" font-family="Atkinson Hyperlegible Next, Arial" font-size="11">
  <rect x="{X0 - 70}" y="{Y0 - 52}" width="{7 * S + 150}" height="{5 * S + 110}" fill="#FFFFFF"/>
  <g stroke="#E4EBDC" stroke-width="1">{rejilla}</g>
  <path d="{W_D}" fill="none" stroke="#6A8059" stroke-width="{S}" stroke-linecap="round" opacity=".85"/>
  <circle cx="{CX}" cy="{CY}" r="{R}" fill="#6A8059" opacity=".85"/>
  <path d="{W_D}" fill="none" stroke="#1E2A1B" stroke-width="1" stroke-dasharray="4 3"/>
  <rect x="{X0}" y="{Y0}" width="{7 * S}" height="{5 * S}" fill="none" stroke="#3E5A34" stroke-width="1.3"/>
  <line x1="{X0 - 10}" y1="{Y0 + 2.5 * S}" x2="{X0 + 7 * S + 10}" y2="{Y0 + 2.5 * S}" stroke="#E0735A" stroke-width="1" stroke-dasharray="6 4"/>
  <text x="{X0 - 33}" y="{Y0 + 2.5 * S + 16}" text-anchor="end" fill="#E0735A">mitad</text>
  {cota_h(X0, X0 + 7 * S, Y0 - 26, "7 S")}
  {cota_v(X0 + 7 * S + 38, Y0, Y0 + 5 * S, "5 S")}
  {cota_v(X0 - 26, Y0, Y0 + 1.75 * S, "1,75 S", lado=-1)}
  {cota_v(X0 - 26, Y0 + 1.75 * S, Y0 + 2.5 * S, "0,75 S", "#E0735A", lado=-1)}
  {cota_h(xs[0], xs[1], Y0 + 5 * S + 24, "1,5 S")}{cota_h(xs[1], xs[2], Y0 + 5 * S + 24, "1,5 S")}{cota_h(xs[2], xs[3], Y0 + 5 * S + 24, "1,5 S")}{cota_h(xs[3], xs[4], Y0 + 5 * S + 24, "1,5 S")}
  {cota_h(X0, X0 + S, Y0 + 0.45 * S, "S")}
</svg>"""
pagina(f"""
<div class="dos centro construccion-pag">
  <div>
    {cabecera("03 · Construcción", "Medidas redondas, en función del trazo.")}
    <p class="texto">Todas las medidas salen del grosor del trazo, <b>S</b>. La cuadrícula es de S × S: el símbolo se puede reconstruir y escalar sin perder sus proporciones.</p>
    <table class="tabla">
      <tr><td>Caja del símbolo</td><td>7 S × 5 S</td></tr>
      <tr><td>Diámetro de la cabeza</td><td>1,75 S</td></tr>
      <tr><td>Aire entre cabeza y arco</td><td>0,75 S</td></tr>
      <tr><td>Borde superior del arco</td><td>A media altura (2,5 S)</td></tr>
      <tr><td>Brazo, valle y pico</td><td>Cada 1,5 S</td></tr>
      <tr><td>Borde superior de los brazos</td><td>Al centro de la cabeza</td></tr>
      <tr><td>Versión pequeña (≤ 32 px)</td><td>Trazo 1,1 S · cabeza 1,9 S</td></tr>
    </table>
    <p class="nota">Línea discontinua: eje del trazo. Rectángulo: caja del símbolo. Extremos siempre redondos.</p>
  </div>
  <div>{guia}</div>
</div>""")

# 6. Versiones
pagina(f'''
{cabecera("04 · Versiones del logo", "Una marca, tres formas de firmar.")}
<div class="tres versiones">
  <div class="caja-logo"><div class="wm">{logo("willo-wordmark-verde.svg")}</div><p class="et">Wordmark · principal</p><p>Web, documentos, presentaciones y comunicación con bancos.</p></div>
  <div class="caja-logo"><div class="ic">{logo("willo-icono-app.svg")}</div><p class="et">Símbolo e icono</p><p>Icono de la app, favicon, avatar en redes y presencia de Noa.</p></div>
  <div class="caja-logo"><div class="hz">{logo("willo-horizontal-color.svg")}</div><p class="et">Horizontal · icono y wordmark</p><p>Cuando hacen falta los dos: firma de correo, tarjetas y pies de página. El icono se apoya en la línea base y mide 0,92 veces la altura de la «l».</p></div>
</div>
<div class="cobranding">
  <div class="banco"><span class="banco-logo">Tu banco</span><span class="sep">·</span><span class="con">con</span><span class="hz-p">{logo("willo-wordmark-verde.svg")}</span></div>
  <p><b>Con un banco.</b> Willo va dentro de la app del banco y en segundo plano: «[Banco] · con Willo», en un solo color y más pequeño que la marca del banco.</p>
</div>''')

# 7. Área de respeto
pagina(f'''
{cabecera("05 · Área de respeto y tamaños mínimos", "Espacio para respirar.")}
<div class="dos">
  <div>
    <div class="respeto"><div class="zona">{logo("willo-wordmark-verde.svg")}<span class="x x1">x</span><span class="x x2">x</span><span class="x x3">x</span><span class="x x4">x</span></div></div>
    <p class="texto">Alrededor del logo se deja libre, como mínimo, la altura <b>x</b> (la altura de la «o»). En el símbolo, x es el diámetro de la cabeza. Nada entra en ese espacio: ni texto, ni bordes, ni otras marcas.</p>
  </div>
  <div>
    <table class="tabla">
      <tr><th>Versión</th><th>Pantalla</th><th>Impresión</th></tr>
      <tr><td>Wordmark</td><td>90 px de ancho</td><td>20 mm</td></tr>
      <tr><td>Horizontal</td><td>120 px de ancho</td><td>30 mm</td></tr>
      <tr><td>Símbolo</td><td>24 px</td><td>8 mm</td></tr>
      <tr><td>Símbolo, versión pequeña</td><td>16–32 px</td><td>5–8 mm</td></tr>
    </table>
    <div class="respeto-ic"><div class="zona-ic">{logo("willo-icono-app.svg")}</div><p>En el icono y el símbolo, el espacio libre es el diámetro de la cabeza (1,75 S).</p></div>
    <div class="tamanos">
      <div>{logo("willo-favicon.svg")}<span>16 px</span></div>
      <div style="width:32px;height:32px">{logo("willo-favicon.svg")}<span>32 px</span></div>
      <div style="width:48px;height:48px">{logo("willo-icono-app.svg")}<span>48 px</span></div>
      <div style="width:72px;height:72px">{logo("willo-icono-app.svg")}<span>72 px</span></div>
    </div>
  </div>
</div>''')

# 8. Color del logo
tiles = [
    ("#F5F7F0", logo("willo-wordmark-verde.svg"), "Verde bosque sobre papel", "wm"),
    ("#3E5A34", logo("willo-wordmark-blanco.svg"), "Blanco sobre verde bosque", "wm"),
    ("#0E140D", logo("willo-wordmark-blanco.svg"), "Blanco sobre noche", "wm"),
    ("#FFFFFF", logo("willo-icono-app.svg"), "Icono: blanco sobre salvia", "ic"),
    ("#F5F7F0", logo("willo-simbolo-salvia.svg"), "Símbolo salvia sobre papel", "ic"),
    ("#FFFFFF", logo("willo-horizontal-noche.svg"), "Una tinta: noche", "hz"),
]
t = "".join(f'<div class="tile" style="background:{f}"><div class="{c}">{l}</div><p>{n}</p></div>' for f, l, n, c in tiles)
pagina(f'''
{cabecera("06 · Color del logo", "Un solo color cada vez.", "El logo siempre va en una sola tinta, sin degradados ni sombras. Sobre fotografía, en blanco y sobre una zona oscura y tranquila de la imagen.")}
<div class="mosaico">{t}</div>''')

# 9. Usos incorrectos
mal = [
    ('style="transform:rotate(-14deg)"', logo("willo-icono-app.svg"), "No girarlo"),
    ('style="transform:scaleX(1.45)"', logo("willo-icono-app.svg"), "No deformarlo"),
    ("", logo("willo-icono-app.svg").replace("#6A8059", "#E0735A"), "No cambiar sus colores"),
    ("", logo("willo-icono-app.svg").replace('<rect width="512" height="512" rx="114" fill="#6A8059"/>', '<defs><linearGradient id="g"><stop offset="0" stop-color="#E9A23B"/><stop offset="1" stop-color="#3E5A34"/></linearGradient></defs><rect width="512" height="512" rx="114" fill="url(#g)"/>'), "No usar degradados"),
    ('style="filter:drop-shadow(8px 10px 4px rgba(0,0,0,.5))"', logo("willo-simbolo-salvia.svg"), "No añadir sombras ni efectos"),
    ("", logo("willo-icono-app.svg").replace('fill="#FFFFFF"/></svg>', 'fill="#FFFFFF"/><circle cx="243" cy="182" r="6" fill="#1E2A1B"/><circle cx="269" cy="182" r="6" fill="#1E2A1B"/></svg>'), "No ponerle cara: no es una mascota"),
    ("", logo("willo-icono-app.svg").replace('cy="186"', 'cy="120"'), "No mover la cabeza"),
    ("", f'<div style="background:#D3DFC8;width:100%;height:100%;display:flex;align-items:center;justify-content:center;border-radius:8px">{logo("willo-simbolo-blanco.svg")}</div>', "No ponerlo sin contraste"),
]
t = "".join(f'<div class="mal"><div class="mal-img"><div {e}>{l}</div><span class="aspa">✕</span></div><p>{n}</p></div>' for e, l, n in mal)
pagina(f'''{cabecera("07 · Usos incorrectos", "Lo que no hacemos con el logo.")}<div class="malos">{t}</div>''')

# 10. Paleta
filas = ""
for nombre, h, rol, uso in PALETA:
    r_, g_, b_ = rgb(h); c, m, y, k = cmyk(h)
    claro = luminancia(h) > 0.4
    filas += (f'<div class="muestra"><div class="chip" style="background:{h};color:{"#1E2A1B" if claro else "#F4F5EF"}">{nombre}</div>'
              f'<p class="cod">{h} · RGB {r_} {g_} {b_} · CMYK {c} {m} {y} {k}</p><p>{rol}</p><p class="uso">{uso}</p></div>')
acentos = ""
for nombre, h, sig in ACENTOS:
    r_, g_, b_ = rgb(h); c, m, y, k = cmyk(h)
    acentos += (f'<div class="muestra"><div class="chip" style="background:{h};color:#1E2A1B">{nombre}</div>'
                f'<p class="cod">{h} · RGB {r_} {g_} {b_} · CMYK {c} {m} {y} {k}</p><p>{sig}</p></div>')
pagina(f'''
{cabecera("08 · Paleta de color", "Verde profundo sobre papel.", "Recuerda a la banca privada y se diferencia del azul de casi todos los bancos. Los acentos ocupan como mucho el 5 % y solo uno por pantalla.")}
<div class="paleta">{filas}</div>
<p class="et" style="margin-top:4mm">Acentos · siempre de relleno con texto oscuro encima, nunca como color de texto</p>
<div class="paleta acentos">{acentos}</div>
<p class="nota">CMYK aproximado a partir de RGB: confirmad las tintas con la imprenta. La salvia media de la web (#A3B18F) queda solo como decoración; el símbolo usa la salvia Willo.</p>''')

# 11. Contraste
filas = "".join(
    f'<tr><td><span class="par" style="background:{f};color:{t}">Aa</span>{d}</td><td>{fmt(contraste(t, f))}</td><td>{nivel(contraste(t, f))}</td></tr>'
    for t, f, d in PARES)
sim = "".join(f'<div class="sim"><span style="background:{h}"></span><span style="background:{deuteranopia(h)}"></span><p>{n}</p></div>'
              for n, h, *_ in PALETA[:5] + [(a, b) for a, b, _ in ACENTOS])
pagina(f'''
<div class="dos">
  <div>
    {cabecera("09 · Contraste y accesibilidad", "Que lo lea quien más lo necesita.")}
    <table class="tabla contraste"><tr><th>Combinación</th><th>Contraste</th><th>WCAG 2.2</th></tr>{filas}</table>
    <p class="nota">Contraste calculado con la fórmula de WCAG. El logo está exento del requisito de contraste, pero el texto y los iconos no.</p>
  </div>
  <div>
    <p class="et">Daltonismo · arriba, color real; abajo, cómo lo ve una persona con deuteranopía</p>
    <div class="sims">{sim}</div>
    <ul class="lista" style="margin-top:5mm">
      <li>Nunca uses solo el color para avisar: siempre icono y palabra («Cuidado»).</li>
      <li>Con deuteranopía, el coral se confunde con la salvia Willo y con la miel: el riesgo siempre lleva icono y palabra.</li>
      <li>Texto de cuerpo de 18–20 px como mínimo e interlineado de 1,5.</li>
      <li>Nada de gris claro sobre blanco: parece elegante, pero deja fuera a muchas personas.</li>
    </ul>
  </div>
</div>''')

# 12. Tipografía
escala = [("Titular grande", 61), ("Titular", 49), ("Sección", 39), ("Subtítulo", 31), ("Destacado", 25), ("Cuerpo", 20), ("Pequeño", 16)]
esc = "".join(f'<div class="paso"><span>{n} · {px} px</span><b style="font-size:{px * 0.62:.1f}pt;font-family:{"Fraunces" if px >= 25 else "Atkinson Hyperlegible Next"};font-weight:{580 if px >= 25 else 450}">Te quedan 312 €</b></div>' for n, px in escala)
pagina(f'''
{cabecera("10 · Tipografía", "Una voz con carácter y dos para leer sin dudas.")}
<div class="dos">
  <div>
    <div class="espec"><p class="muestra-f">Aa</p><div><p class="et">Fraunces · titulares</p><p>Serif con calidez para la marca: web, presentaciones y documentos para bancos. Peso 560–600, tamaño óptico alto, SOFT 30 y WONK 0. Solo a partir de 24 px. Nunca dentro de la app.</p></div></div>
    <div class="espec"><p class="muestra-g">Aa</p><div><p class="et">Atkinson Hyperlegible Next · texto</p><p>Del Braille Institute, pensada para baja visión: cada letra es inconfundible. Para todo lo que leen las personas: la app, Noa, avisos y Lectura Fácil, también los títulos. Cuerpo mínimo de 18–20 px.</p></div></div>
    <div class="espec"><p class="muestra-m">0O</p><div><p class="et">Atkinson Hyperlegible Mono · datos</p><p>Ancho fijo y cero con barra. Solo para IBAN, códigos de verificación, referencias y números de expediente.</p></div></div>
    <ul class="lista">
      <li>Escala de 1,25 entre tamaños. Como mucho dos pesos por pieza.</li>
      <li>Cifras tabulares en los importes: 1.250,00 €.</li>
      <li><b>El nombre siempre es «Willo», con W mayúscula</b>, en cualquier texto: titulares, frases, correos y redes. «willo» en minúscula solo existe en el logo dibujado.</li>
    </ul>
    <div class="combinacion"><p class="et">Combinación para la marca</p><p class="comb-t">Entiende tu dinero.</p><p class="comb-p">Willo explica la app de tu banco con palabras sencillas y te avisa si algo parece una estafa. La decisión siempre es tuya.</p></div>
  </div>
  <div class="escala">{esc}</div>
</div>''')

# 12b. Tipografía en la app
pagina(f"""
{cabecera("10 · Tipografía en la app", "Lo que leen las personas, siempre claro.", "WCAG no exige una tipografía concreta, pero la norma de Lectura Fácil (UNE 153101 EX) recomienda letra sin serifa. Estas reglas valen para la app, Noa y cualquier texto para usuarios.")}
<div class="tres tipo-app">
  <div class="tarjeta blanca">
    <p class="et">En la app y con Noa</p>
    <p class="demo-titulo">Te quedan 312&nbsp;€</p>
    <p class="demo-texto">Cobras la pensión el día 25. Faltan 6 días.</p>
    <ul class="lista">
      <li>Solo Atkinson Hyperlegible Next, también en los títulos.</li>
      <li>Cuerpo de 18–20 px como mínimo, interlineado de 1,5.</li>
      <li>Texto alineado a la izquierda, nunca justificado.</li>
      <li>Sin frases enteras en mayúsculas ni en cursiva.</li>
    </ul>
  </div>
  <div class="tarjeta blanca">
    <p class="et">Códigos, IBAN y referencias</p>
    <p class="confusion">Il1 · O0</p>
    <p class="demo-texto">En un código no hay contexto que ayude: cada carácter tiene que ser inconfundible y estar en su sitio.</p>
    <ul class="lista">
      <li>Usa <b>Atkinson Hyperlegible Mono</b>: ancho fijo, cero con barra y la «i», la «ele» y el uno distintos.</li>
      <li>Agrupa de 4 en 4: <span class="codigo">ES12 3456 7890 1234 5678 9012</span></li>
    </ul>
  </div>
  <div class="tarjeta blanca">
    <p class="et">Fraunces, solo para la marca</p>
    <p class="demo-fraunces">Te lo explico.<br>Tú decides.</p>
    <ul class="lista">
      <li>Web, presentaciones, documentos para bancos y este manual.</li>
      <li>A partir de 24 px y nunca en texto corrido.</li>
      <li>Las etiquetas pequeñas en mayúsculas del manual son para impresos, no para la app.</li>
    </ul>
  </div>
</div>""")

# 13. Tono de voz
reglas = [
    ("Una idea por frase, palabras de casa", "Tienes 1.250 € en tu cuenta.", "El saldo disponible asciende a 1.250,00 €."),
    ("Trato adulto, sin diminutivos", "¿Envío los 300 € a Carmen?", "¡Muy bien! Hacemos una transferencia chiquitita."),
    ("Avisar con hechos y devolver la decisión", "Este mensaje pide tu clave. Tu banco nunca la pide. ¿Sigues o lo dejamos?", "¡ALERTA! Operación bloqueada."),
    ("Explicar la palabra del banco", "Necesito el IBAN: es el número de cuenta y empieza por ES.", "Introduzca el IBAN del beneficiario."),
    ("Calma y exactitud", "Hecho. Has enviado 50 € a Carmen.", "¡Genial! ¡Listo! 🎉"),
]
filas = "".join(f'<div class="regla"><p class="et">{t}</p><p class="si">{s}</p><p class="no">{n}</p></div>' for t, s, n in reglas)
pagina(f'''
{cabecera("11 · Tono de voz", "Como el empleado de sucursal de toda la vida.", "Claro, sereno, respetuoso y fiable. La persona elige la primera vez si quiere que la tratemos de tú o de usted; dentro de un banco, seguimos su convención.")}
<div class="reglas">{filas}</div>''')

# 14. Elementos gráficos
iconos = {
    "Saldo": '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18M15 15h3"/>',
    "Recibo": '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
    "Hablar": '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    "Aviso": '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.5"/>',
    "Familia": '<circle cx="8" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20a5 5 0 0 1 10 0M14 20a4 4 0 0 1 7 0"/>',
    "Hecho": '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
}
ic = "".join(f'<div class="icono"><svg viewBox="0 0 24 24">{p}</svg><span>{n}</span></div>' for n, p in iconos.items())
pagina(f'''
{cabecera("12 · Elementos gráficos", "Del símbolo salen todos los recursos.")}
<div class="dos">
  <div>
    <div class="recurso">
      <svg viewBox="0 0 400 300"><rect width="400" height="300" rx="12" fill="#3E5A34"/>
        <path d="M-40 120 C-40 240 30 330 90 330 C150 330 180 190 230 190 C280 190 310 330 370 330" fill="none" stroke="#6A8059" stroke-width="58" stroke-linecap="round" opacity=".55"/>
        <circle cx="312" cy="96" r="40" fill="#6A8059"/>
        <text x="30" y="78" font-family="Fraunces, Georgia" font-weight="600" font-size="30" fill="#F4F5EF">Te lo explico.</text>
        <text x="30" y="116" font-family="Fraunces, Georgia" font-weight="600" font-size="30" fill="#F4F5EF">Tú decides.</text>
      </svg>
    </div>
    <p class="texto"><b>Recortes del símbolo.</b> El arco y la cabeza, ampliados y cortados por el borde, en tonos del mismo color. Sustituyen a los círculos decorativos genéricos. La cabeza puede representar a Noa y latir suavemente cuando habla.</p>
  </div>
  <div>
    <p class="et">Iconos</p>
    <div class="iconos">{ic}</div>
    <p class="texto">De línea, con un solo grosor y extremos redondos, como el símbolo. Siempre acompañados de su palabra.</p>
    <p class="et" style="margin-top:5mm">Movimiento y voz</p>
    <p class="texto">Transiciones de 250–400 ms, sin rebotes. Noa habla pausada, a unas 140 palabras por minuto.</p>
  </div>
</div>''')

# 15. Fotografía
pagina(f'''
{cabecera("13 · Fotografía", "Personas reales haciendo las cosas por sí mismas.")}
<div class="dos">
  <div class="foto-si">
    <p class="et">Sí</p>
    <ul class="lista">
      <li>Personas mayores reales (65–85 años) y personas con discapacidad intelectual, con su consentimiento.</li>
      <li>Haciendo las cosas por sí mismas: consultando el móvil en su cocina, en el mercado, en el banco.</li>
      <li>Luz natural, estilo documental y tonos cálidos que tiran hacia el papel y el verde.</li>
      <li>Encuadres tranquilos con espacio libre para el texto.</li>
    </ul>
  </div>
  <div class="foto-no">
    <p class="et">No</p>
    <ul class="lista">
      <li>Fotos de banco de imágenes: pulgar arriba, sonrisas forzadas.</li>
      <li>El nieto que enseña a la abuela, o la persona mayor frágil y desvalida.</li>
      <li>Clichés de seguridad: candados, escudos, hackers encapuchados.</li>
      <li>Filtros fríos, saturados o en blanco y negro dramático.</li>
    </ul>
  </div>
</div>
<div class="franja"><span style="background:#C9B79C"></span><span style="background:#8E9C77"></span><span style="background:#E8DCC6"></span><span style="background:#5E6B4E"></span><span style="background:#F1EADB"></span><p>Tonos de referencia para el tratamiento de la imagen</p></div>''')

# 16. Aplicaciones
pagina(f'''
{cabecera("14 · Aplicaciones", "La marca en el día a día.")}
<div class="apps">
  <div class="app">
    <div class="movil"><div class="pantalla">
      {"".join(f'<div class="app-ico vacio"></div>' for _ in range(5))}<div class="app-ico">{logo("willo-icono-app.svg")}<span>Willo</span></div>{"".join(f'<div class="app-ico vacio"></div>' for _ in range(6))}
    </div></div>
    <p class="et">Icono de la app</p>
  </div>
  <div class="app">
    <div class="tarjetas-v">
      <div class="tv anverso">{logo("willo-simbolo-blanco.svg")}</div>
      <div class="tv reverso"><div class="tv-wm">{logo("willo-wordmark-verde.svg")}</div><p><b>Nombre Apellido</b><br>Cargo</p><p class="tv-dato">correo · teléfono<br>willo.es</p></div>
    </div>
    <p class="et">Tarjeta de visita · 85 × 55 mm</p>
  </div>
  <div class="app">
    <div class="pila"><div class="firma"><div class="firma-hz">{logo("willo-horizontal-color.svg")}</div><p><b>Nombre Apellido</b> · Cargo<br>Te lo explico. Tú decides.</p></div>
    <div class="cabecera-banco"><span>Tu banco</span><span class="con-w">con {logo("willo-wordmark-verde.svg")}</span></div></div>
    <p class="et">Firma de correo y cabecera en la app del banco</p>
  </div>
</div>''')

# 17. Lo que nunca hacemos
nunca = [
    ("Ponerle cara a Noa", "Ni ojos ni mascota. La cabeza del símbolo basta para representar su presencia."),
    ("Mezclar acentos", "Un acento por pantalla. Nada de círculos decorativos de colores."),
    ("Redondear todo", "Ni botones de pastilla ni radios enormes. Fraunces nunca en negra ni con WONK."),
    ("Fotos tópicas", "Ni pulgares arriba ni clichés de seguridad."),
    ("Gris claro sobre blanco", "Si no se lee bien a la primera, no vale."),
]
filas = "".join(f'<div class="nunca"><b>{t}</b><span>{d}</span></div>' for t, d in nunca)
pagina(f'''
<div class="dos arriba">
  <div>
    {cabecera("15 · Lo que nunca hacemos", "Cinco errores que abaratan la marca.")}
    <div class="nuncas">{filas}</div>
  </div>
  <div class="cierre">
    <div class="cierre-ic">{logo("willo-icono-app.svg")}</div>
    <p class="et">Archivos</p>
    <p class="texto">marca/logo · SVG del símbolo, el icono, el wordmark y la versión horizontal<br>marca/logo/png · PNG transparentes e iconos de 16 a 1024 px<br>marca/generar_marca.py · geometría del logo</p>
    <p class="et" style="margin-top:5mm">Antes de publicar una pieza</p>
    <ul class="lista"><li>¿Se entiende a la primera?</li><li>¿Un solo acento y un solo color de logo?</li><li>¿Contraste AA como mínimo?</li><li>¿La persona decide, y no Willo?</li></ul>
  </div>
</div>''')

CSS = (AQUI / "manual.css").read_text(encoding="utf-8")
(AQUI / "manual-de-marca-willo.html").write_text(
    f'<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Willo · Manual de marca</title><style>{CSS}</style></head><body>'
    + re.sub(r"(\d) (%|€)", "\\1&nbsp;\\2", "\n".join(paginas)) + "</body></html>", encoding="utf-8")
print("ok", len(paginas), "páginas")
for t, f, d in PARES:
    print(f"{d}: {fmt(contraste(t, f))}")
