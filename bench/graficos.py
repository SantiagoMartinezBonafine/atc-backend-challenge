import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter
import pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / 'docs' / 'graficos'
OUT.mkdir(parents=True, exist_ok=True)

ORIG = '#c0392b'
OPT = '#1e8449'
GRIS = '#4a4a4a'
FONDO = '#ffffff'

plt.rcParams.update({
    'figure.facecolor': FONDO,
    'axes.facecolor': FONDO,
    'font.size': 11,
    'axes.titlesize': 13,
    'axes.titleweight': 'bold',
    'axes.edgecolor': '#cccccc',
    'axes.grid': True,
    'grid.color': '#e8e8e8',
    'grid.linewidth': 0.8,
    'axes.axisbelow': True,
})

def guardar(fig, nombre):
    for ext in ('png',):
        fig.savefig(OUT / f'{nombre}.{ext}', dpi=160, bbox_inches='tight',
                    facecolor=FONDO)
    plt.close(fig)
    print(f'  {nombre}.png')

def etiquetar(ax, barras, textos, dy=0.01):
    limite = ax.get_ylim()[1]
    for barra, texto in zip(barras, textos):
        ax.text(barra.get_x() + barra.get_width() / 2,
                barra.get_height() + limite * dy, texto,
                ha='center', va='bottom', fontweight='bold', fontsize=11)

fig, ax = plt.subplots(figsize=(8, 4.8))
etiquetas = ['Cache fria\n(primera busqueda)', 'Cache caliente\n(busqueda repetida)']
x = range(len(etiquetas))
ancho = 0.36
b1 = ax.bar([i - ancho / 2 for i in x], [28.2, 27.6], ancho,
            label='Original', color=ORIG)
b2 = ax.bar([i + ancho / 2 for i in x], [6.1, 0.05], ancho,
            label='Optimizada', color=OPT)
ax.set_yscale('log')
ax.set_xticks(list(x))
ax.set_xticklabels(etiquetas)
ax.set_ylabel('Segundos (escala log)')
ax.set_title('Latencia de una busqueda (1 usuario, sin eventos)')
ax.set_ylim(0.02, 120)
ax.set_yticks([0.05, 0.1, 1, 10, 30])
ax.set_yticklabels(['0,05', '0,1', '1', '10', '30'])
for barra, texto in zip(list(b1) + list(b2), ['28,2 s', '27,6 s', '6,1 s', '~50 ms']):
    ax.text(barra.get_x() + barra.get_width() / 2, barra.get_height() * 1.25,
            texto, ha='center', va='bottom', fontweight='bold', fontsize=11)
ax.legend(frameon=False, loc='upper center', ncol=2)
ax.text(0.5, -0.26, '4,6x mas rapido en frio  ·  ~550x mas rapido en caliente',
        transform=ax.transAxes, ha='center', fontsize=10, color=GRIS)
guardar(fig, '1-latencia-por-busqueda')

fig, ax = plt.subplots(figsize=(8, 4.8))
percentiles = ['p50', 'p95', 'p99']
medios = [10, 400, 1500]
bajos = [0, 200, 1100]
altos = [20, 600, 1900]
err = [[m - b for m, b in zip(medios, bajos)], [a - m for a, m in zip(altos, medios)]]
barras = ax.bar(percentiles, medios, color=OPT, width=0.5,
                yerr=err, capsize=8, ecolor='#1b4332')
ax.set_ylabel('Milisegundos')
ax.set_title('Latencia bajo carga sostenida — 300 busquedas/min durante 3 min')
ax.set_ylim(0, 2300)
for barra, texto in zip(barras, ['~0 ms', '0,2 - 0,6 s', '1,1 - 1,9 s']):
    ax.text(barra.get_x() + barra.get_width() / 2, barra.get_height() + 250,
            texto, ha='center', fontweight='bold', fontsize=11)
ax.text(0.5, -0.26,
        'La implementacion original no aparece porque no devolvio ninguna respuesta:\n'
        'las 900 busquedas terminaron en 429. Las barras muestran el rango de varias corridas.',
        transform=ax.transAxes, ha='center', fontsize=10, color=ORIG)
guardar(fig, '2-percentiles-bajo-carga')

fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(10, 4.4))
b = ax1.bar(['Original', 'Optimizada'], [960, 28], color=[ORIG, OPT], width=0.5)
ax1.set_ylabel('Llamadas')
ax1.set_title('Llamadas al upstream en 3 min')
ax1.set_ylim(0, 1150)
etiquetar(ax1, b, ['960', '28'])
ax1.text(0.5, -0.18, '34x menos trafico contra la API mock',
         transform=ax1.transAxes, ha='center', fontsize=10, color=GRIS)

b = ax2.bar(['Original', 'Optimizada'], [900, 0], color=[ORIG, OPT], width=0.5)
ax2.set_ylabel('Respuestas 429')
ax2.set_title('Rechazos por rate limit')
ax2.set_ylim(0, 1080)
etiquetar(ax2, b, ['900', '0'])
ax2.text(0.5, -0.18, 'El limitador replica la ventana deslizante del mock',
         transform=ax2.transAxes, ha='center', fontsize=10, color=GRIS)
fig.tight_layout()
guardar(fig, '3-presupuesto-de-requests')

fig, ax = plt.subplots(figsize=(8.6, 3.6))
ax.barh([1], [900], color=ORIG, height=0.5)
ax.barh([0], [900], color=OPT, height=0.5)
ax.set_yticks([0, 1])
ax.set_yticklabels(['Optimizada', 'Original'])
ax.set_xlim(0, 1250)
ax.set_xticks([0, 300, 600, 900])
ax.set_xlabel('Busquedas (de 900)')
ax.set_title('Calidad de la respuesta bajo carga, con eventos cada 10 s')
ax.text(920, 1, '900 fallidas (429)', va='center', fontweight='bold', color=ORIG)
ax.text(920, 0, '900 exactas', va='center', fontweight='bold', color=OPT)
ax.grid(axis='y', visible=False)
ax.text(0.5, -0.42,
        'Exacta = identica a la disponibilidad real en el instante de responder.\n'
        'Ninguna respuesta salio desactualizada ni incompleta.',
        transform=ax.transAxes, ha='center', fontsize=10, color=GRIS)
guardar(fig, '4-calidad-de-respuesta')

fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(10, 4.4))
b = ax1.bar(['Array-of-\nStructures', 'Structure-of-\nArrays'], [304.8, 21.0],
            color=[ORIG, OPT], width=0.5)
ax1.set_ylabel('Bytes por turno')
ax1.set_title('Memoria residente del cache de turnos')
ax1.set_ylim(0, 360)
etiquetar(ax1, b, ['305 B', '21 B'])
ax1.text(0.5, -0.2, '14,5x menos memoria', transform=ax1.transAxes,
         ha='center', fontsize=10, color=GRIS)

b = ax2.bar(['Array-of-\nStructures', 'Structure-of-\nArrays'], [80640, 126],
            color=[ORIG, OPT], width=0.5)
ax2.set_yscale('log')
ax2.set_ylabel('Strings vivos (escala log)')
ax2.set_title('Objetos que el GC debe recorrer')
ax2.yaxis.set_major_formatter(FuncFormatter(lambda v, _: f'{int(v):,}'.replace(',', '.')))
for barra, texto in zip(b, ['80.640', '126']):
    ax2.text(barra.get_x() + barra.get_width() / 2, barra.get_height() * 1.3,
             texto, ha='center', fontweight='bold')
ax2.set_ylim(50, 400000)
ax2.text(0.5, -0.2, '640x menos strings gracias al diccionario internado',
         transform=ax2.transAxes, ha='center', fontsize=10, color=GRIS)
fig.tight_layout()
guardar(fig, '5-memoria-soa-vs-aos')

fig, ax = plt.subplots(figsize=(8, 4.2))
capas = ['L1 en proceso\n(SoA)', 'L2 Redis', 'Upstream\n(API mock)']
valores = [27829, 22, 28]
barras = ax.bar(capas, valores, color=['#1e8449', '#2874a6', '#c0392b'], width=0.5)
ax.set_yscale('log')
ax.set_ylabel('Lecturas resueltas (escala log)')
ax.set_title('De donde sale cada lectura — 900 busquedas, 3 min')
ax.set_ylim(5, 200000)
ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: f'{int(v):,}'.replace(',', '.')))
for barra, texto in zip(barras, ['27.829', '22', '28']):
    ax.text(barra.get_x() + barra.get_width() / 2, barra.get_height() * 1.4,
            texto, ha='center', fontweight='bold')
ax.text(0.5, -0.2, '99,85 % de las lecturas no salen del proceso',
        transform=ax.transAxes, ha='center', fontsize=10, color=GRIS)
guardar(fig, '6-origen-de-las-lecturas')



def resumen():
    fig, ax = plt.subplots(2, 2, figsize=(9.6, 7.2))

    a = ax[0][0]
    b1 = a.bar([0, 1], [28.2, 27.6], 0.34, color=ORIG, label='Original')
    b2 = a.bar([0.36, 1.36], [6.1, 0.05], 0.34, color=OPT, label='Optimizada')
    a.set_yscale('log')
    a.set_ylim(0.03, 150)
    a.set_xticks([0.18, 1.18])
    a.set_xticklabels(['Cache fria', 'Cache caliente'])
    a.set_yticks([0.05, 1, 10])
    a.set_yticklabels(['0,05', '1', '10'])
    a.set_ylabel('Segundos (log)')
    a.set_title('Latencia de una busqueda')
    for bar, t in zip(list(b1) + list(b2), ['28,2 s', '27,6 s', '6,1 s', '~50 ms']):
        a.text(bar.get_x() + bar.get_width() / 2, bar.get_height() * 1.3, t,
               ha='center', fontweight='bold', fontsize=9)
    a.legend(frameon=False, fontsize=9, loc='upper center', ncol=2)
    a.text(0.5, -0.30, '4,6x mas rapido en frio  ·  ~550x en caliente',
           transform=a.transAxes, ha='center', fontsize=8.5, color=GRIS)

    a = ax[0][1]
    bars = a.bar(['p50', 'p95', 'p99'], [10, 400, 1500], 0.45, color=OPT,
                 yerr=[[10, 200, 400], [10, 200, 400]], capsize=6, ecolor='#14532d')
    a.set_ylim(0, 2400)
    a.set_ylabel('Milisegundos')
    a.set_title('Latencia bajo carga (300 busq./min)')
    for bar, t in zip(bars, ['~0 ms', '0,2-0,6 s', '1,1-1,9 s']):
        a.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 280, t,
               ha='center', fontweight='bold', fontsize=9)
    a.text(0.5, -0.30, 'La original no aparece: 900/900 terminaron en 429',
           transform=a.transAxes, ha='center', fontsize=8.5, color=ORIG)

    a = ax[1][0]
    bars = a.bar(['Original', 'Optimizada'], [960, 28], 0.45, color=[ORIG, OPT])
    a.set_ylim(0, 1150)
    a.set_ylabel('Llamadas')
    a.set_title('Llamadas al upstream en 3 min')
    for bar, t in zip(bars, ['960', '28']):
        a.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 40, t,
               ha='center', fontweight='bold', fontsize=10)
    a.text(0.5, -0.24, '34x menos trafico  ·  429 recibidos: 900 -> 0',
           transform=a.transAxes, ha='center', fontsize=8.5, color=GRIS)

    a = ax[1][1]
    bars = a.bar(['Array-of-\nStructures', 'Structure-of-\nArrays'], [304.8, 21.0],
                 0.45, color=[ORIG, OPT])
    a.set_ylim(0, 370)
    a.set_ylabel('Bytes por turno')
    a.set_title('Memoria del cache de turnos')
    for bar, t in zip(bars, ['305 B', '21 B']):
        a.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 12, t,
               ha='center', fontweight='bold', fontsize=10)
    a.text(0.5, -0.30, '14,5x menos memoria  ·  640x menos strings vivos',
           transform=a.transAxes, ha='center', fontsize=8.5, color=GRIS)

    fig.tight_layout(h_pad=4.5)
    fig.savefig(OUT / 'resumen.png', dpi=110, bbox_inches='tight',
                facecolor=FONDO, pad_inches=0.35)
    plt.close(fig)
    print('  resumen.png')

resumen()
print('\nGraficos en docs/graficos/')
