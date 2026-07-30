/**
 * Cucumber corre los casos de uso escritos en Gherkin (features/*.feature).
 *
 * Por que Cucumber ADEMAS de Jest:
 *  - Jest verifica unidades (el token bucket refilla bien, el SoA guarda bien).
 *  - Cucumber verifica CASOS DE USO en lenguaje de negocio: "dado que la API
 *    esta caida, cuando busco disponibilidad, entonces recibo el ultimo dato
 *    conocido". Ese escenario es un requisito del enunciado, no un detalle de
 *    implementacion, y conviene que se lea como tal.
 */
module.exports = {
  default: {
    require: ['features/step_definitions/**/*.ts'],
    requireModule: ['ts-node/register'],
    format: ['progress-bar', 'summary'],
    formatOptions: { snippetInterface: 'async-await' },
    publishQuiet: true,
  },
};
