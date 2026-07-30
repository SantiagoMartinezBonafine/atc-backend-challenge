import { Slot } from '../../domain/model/slot';
import { SoaSlotStore } from './soa-slot-store';

const slot = (hour: number, date = '2022-08-25'): Slot => ({
  price: 1000 + hour,
  duration: 60,
  datetime: `${date} ${String(hour).padStart(2, '0')}:00:00`,
  start: `${String(hour).padStart(2, '0')}:00`,
  end: `${String(hour + 1).padStart(2, '0')}:00`,
  _priority: 1,
});

describe('SoaSlotStore', () => {
  let now = 1_000_000;
  const clock = () => now;

  beforeEach(() => {
    now = 1_000_000;
  });

  it('devuelve exactamente los mismos slots que se guardaron', () => {
    const store = new SoaSlotStore({ now: clock });
    const slots = [slot(10), slot(11), slot(12)];

    store.set('k', slots, 1000, 5000);

    expect(store.get('k')?.slots).toEqual(slots);
  });

  it('preserva el orden de las propiedades para que V8 use un unico hidden class', () => {
    const store = new SoaSlotStore({ now: clock });
    store.set('k', [slot(9)], 1000, 5000);

    expect(Object.keys(store.get('k')!.slots[0])).toEqual([
      'price',
      'duration',
      'datetime',
      'start',
      'end',
      '_priority',
    ]);
  });

  it('interna los strings repetidos: 100 canchas con los mismos horarios comparten diccionario', () => {
    const store = new SoaSlotStore({ now: clock });
    const slots = Array.from({ length: 24 }, (_, i) => slot(i));

    for (let court = 0; court < 100; court++) {
      store.set(`court:${court}`, slots, 1000, 60000);
    }

    expect(store.stats().dictSize).toBeLessThanOrEqual(60);
    expect(store.stats().slots).toBe(2400);
  });

  it('marca como stale al pasar el soft TTL pero sigue devolviendo el valor', () => {
    const store = new SoaSlotStore({ now: clock });
    store.set('k', [slot(10)], 1000, 5000);

    now += 1500;
    const result = store.get('k');

    expect(result).not.toBeNull();
    expect(result!.isStale).toBe(true);
    expect(result!.slots).toHaveLength(1);
  });

  it('descarta el valor al pasar el hard TTL', () => {
    const store = new SoaSlotStore({ now: clock });
    store.set('k', [slot(10)], 1000, 5000);

    now += 5001;

    expect(store.get('k')).toBeNull();
  });

  it('evicciona por LRU cuando se supera el presupuesto de memoria', () => {
    const slots = Array.from({ length: 10 }, (_, i) => slot(i));
    const medidor = new SoaSlotStore({ now: clock });
    medidor.set('a', slots, 10000, 10000);
    const bytesPorEntrada = medidor.stats().usedBytes;
    const store = new SoaSlotStore({
      now: clock,
      maxBytes: bytesPorEntrada * 2 + 1,
    });

    store.set('a', slots, 10000, 10000);
    store.set('b', slots, 10000, 10000);
    store.get('a');
    store.set('c', slots, 10000, 10000);

    expect(store.has('a')).toBe(true);
    expect(store.has('b')).toBe(false);
    expect(store.has('c')).toBe(true);
    expect(store.stats().evictions).toBeGreaterThan(0);
  });

  it('compacta el diccionario sin corromper los datos ya guardados', () => {
    const store = new SoaSlotStore({ now: clock, maxDictSize: 40 });
    const vivo = [slot(8, '2022-09-01'), slot(9, '2022-09-01')];
    store.set('vivo', vivo, 100000, 100000);

    for (let d = 1; d <= 20; d++) {
      const date = `2023-01-${String(d).padStart(2, '0')}`;
      store.set(`tmp:${d}`, [slot(7, date), slot(8, date)], 1, 1);
      store.delete(`tmp:${d}`);
    }
    store.set('trigger', [slot(23, '2024-05-05')], 100000, 100000);

    expect(store.get('vivo')!.slots).toEqual(vivo);
  });

  it('peek informa la frescura sin materializar los Slot', () => {
    const store = new SoaSlotStore({ now: clock });
    store.set('k', [slot(10), slot(11)], 1000, 5000);

    expect(store.peek('k')).toMatchObject({ isStale: false });
    now += 1500;
    expect(store.peek('k')).toMatchObject({ isStale: true });
    now += 5000;
    expect(store.peek('k')).toBeNull();
  });

  it('soporta mas de 65.535 strings internados sin truncar los ids', () => {
    const store = new SoaSlotStore({ now: clock, maxDictSize: 500000 });
    const muchos: Slot[] = Array.from({ length: 70000 }, (_, i) => ({
      price: i,
      duration: 60,
      datetime: `2022-08-25 dt-${i}`,
      start: `start-${i}`,
      end: `end-${i}`,
      _priority: 0,
    }));
    store.set('k', muchos, 100000, 100000);

    const leidos = store.get('k')!.slots;
    expect(leidos[69999].start).toBe('start-69999');
    expect(leidos[65536].end).toBe('end-65536');
  });

  it('satura en vez de truncar en silencio valores fuera de rango', () => {
    const store = new SoaSlotStore({ now: clock });
    store.set(
      'k',
      [{ ...slot(10), duration: 70000, _priority: 40000 }],
      1000,
      5000,
    );

    const leido = store.get('k')!.slots[0];
    expect(leido.duration).toBe(65535);
    expect(leido._priority).toBe(32767);
  });

  it('deleteByPrefix saca todas las fechas de una cancha en una pasada', () => {
    const store = new SoaSlotStore({ now: clock });
    store.set('atc:v1:slots:1:10:2022-08-25', [slot(9)], 1000, 5000);
    store.set('atc:v1:slots:1:10:2022-08-26', [slot(9)], 1000, 5000);
    store.set('atc:v1:slots:1:11:2022-08-25', [slot(9)], 1000, 5000);

    expect(store.deleteByPrefix('atc:v1:slots:1:10:')).toBe(2);
    expect(store.has('atc:v1:slots:1:11:2022-08-25')).toBe(true);
  });

  it('barre las entradas vencidas antes de evictar informacion viva', () => {
    const slots = Array.from({ length: 10 }, (_, i) => slot(i));
    const medidor = new SoaSlotStore({ now: clock });
    medidor.set('viva-1', slots, 10000, 10000);
    const store = new SoaSlotStore({
      now: clock,
      maxBytes: medidor.stats().usedBytes * 2,
    });
    store.set('muerta', slots, 10, 20);
    now += 100;
    store.set('viva-1', slots, 100000, 100000);
    store.set('viva-2', slots, 100000, 100000);

    expect(store.has('muerta')).toBe(false);
    expect(store.has('viva-1')).toBe(true);
    expect(store.has('viva-2')).toBe(true);
  });

  it('deleteMany borra en lote y reporta cuantas claves saco', () => {
    const store = new SoaSlotStore({ now: clock });
    store.set('a', [slot(1)], 1000, 1000);
    store.set('b', [slot(2)], 1000, 1000);

    expect(store.deleteMany(['a', 'b', 'inexistente'])).toBe(2);
    expect(store.stats().entries).toBe(0);
  });

  it('usa un orden de magnitud menos memoria que el equivalente array-of-objects', () => {
    const store = new SoaSlotStore({ now: clock });
    const slots = Array.from({ length: 48 }, (_, i) => slot(i % 24));
    for (let i = 0; i < 200; i++) store.set(`k${i}`, slots, 100000, 100000);

    const stats = store.stats();
    const bytesPorSlot = stats.usedBytes / stats.slots;

    expect(bytesPorSlot).toBeLessThan(35);
  });
});
