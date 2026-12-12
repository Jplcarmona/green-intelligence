# Green Intelligence Agent 2.0

El asistente usa Granite 4 3B en Ollama local para interpretar la solicitud, seleccionar herramientas y organizar hallazgos. Las consultas y cálculos salen de PostgreSQL Gold y del análisis del servidor. Cada evidencia guarda su herramienta, fuente, corte, unidad en la métrica o tabla, filtros y limitaciones. Las cifras visibles se construyen a partir de esa evidencia.

## Flujo

1. El servidor autentica al usuario, recupera el contexto del chat propio y registra las herramientas que permite su rol. El historial del asistente conserva hasta 16 referencias de consulta, hasta 12 referencias a entidades y preferencias de presentación por conversación. El planificador recibe un subconjunto acotado y los seguimientos vuelven a consultar Gold.
2. El modelo propone el objetivo y las consultas. Una consulta directa puede resolverse con una inferencia y una herramienta. El servidor comprueba fechas, medidas, desgloses y filtros explícitos antes de ejecutar.
3. El orquestador compara la evidencia reunida con el objetivo. Puede solicitar otra planificación o recuperar evidencia complementaria a partir de un periodo ya comprobado. Los presupuestos admiten hasta dos, tres o cinco rondas y dos, cinco u ocho intentos de herramienta según el nivel. El plazo global es de 65 segundos.
4. El motor analítico obtiene indicadores, variaciones, rankings, concentración, retención, reactivación y tendencias en consultas parametrizadas. Distingue compradores recurrentes, reactivados y de primera compra observada. Las comparaciones usan operaciones confirmadas. Dos cortes predictivos comparables requieren la misma versión. El asistente muestra el modelo, corte, versión, generación, variables, horizonte y cobertura en la medida en que estén disponibles.
5. La síntesis ordena hallazgos, prioriza acciones sobre entidades verificadas y plantea hipótesis con un modo de comprobarlas. Para relacionar comparaciones comprueba periodos y filtros. Las cifras y distinciones como ausencia observada, riesgo estimado y contribución económica provienen del cálculo. Una investigación que pierde cobertura muestra un resultado parcial.

**Análisis → Asistente** presenta los botones **Enviar** e **Investigar**. El segundo amplía el presupuesto de análisis. El servidor usa NDJSON para transmitir progreso y, luego de validar la evidencia, la respuesta. **Cancelar** detiene la generación o abandona la espera. Las consultas SQL que ya comenzaron quedan sujetas al límite de la transacción de lectura. El historial y la auditoría usan las tablas existentes de PostgreSQL.

Las definiciones se buscan por términos y relevancia en secciones autorizadas de la guía, las reglas del MVP y el [glosario de indicadores, variables y procedimientos](CONOCIMIENTO_ASISTENTE.md). Cada sección tiene permisos propios. Los importes, saldos e indicadores actuales se consultan en Gold. La recuperación textual mantiene el procesamiento local y evita cargar otro modelo.

## Gráficos desde el chat

Pide «Grafica las ventas de cada ciudad en octubre de 2026» o «Grafica las unidades semanales del pronóstico del producto A». El gráfico de barras o líneas aparece junto con la respuesta. El cursor, el teclado y el toque muestran los valores de cada punto. La tabla conserva su formato y la evidencia muestra corte y fuente.

«Grafícalo en barras» vuelve a consultar el mismo alcance. «Prefiero gráficos de líneas» y «Prefiero respuestas breves» guardan preferencias para ese chat. Las series con unidades incompatibles se conservan en la tabla. Los datos faltantes quedan como huecos en la línea.

## Configuración local

| Variable | Valor inicial |
| --- | --- |
| `GREEN_ASSISTANT_ENGINE` | `ollama` |
| `GREEN_ASSISTANT_URL` | `http://127.0.0.1:11434` |
| `GREEN_ASSISTANT_MODEL` | `granite4:3b` |
| `GREEN_ASSISTANT_CONTEXT` | `4096` |
| `GREEN_ASSISTANT_KEEP_ALIVE` | `30m` |

Abre el servidor de Ollama local con Granite ya disponible y usa `Iniciar.cmd` o el arranque Node habitual. El adaptador admite solo HTTP de bucle local, detecta las capacidades del modelo y bloquea los modelos marcados como remotos. Para operar Ollama en modo local exclusivo, su configuración admite `OLLAMA_NO_CLOUD=1`. [Documentación de Ollama](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)

Ante un fallo del modelo, una consulta normal puede conservar una respuesta guiada identificada. Una investigación ya iniciada devuelve la evidencia comprobada y señala qué quedó pendiente. La configuración mantiene una sola inferencia a la vez y permite cinco solicitudes activas con una por usuario.

## Validación local

Para las pruebas PostgreSQL en memoria, establece `GREEN_PGLITE_MODULE` con la ruta absoluta al módulo local de PGlite. En este espacio de trabajo puede usarse la copia de `.local/pglite-test/package/dist/index.js`.

```powershell
$env:GREEN_PGLITE_MODULE = (Resolve-Path '.local/pglite-test/package/dist/index.js').Path
node --test --test-concurrency=1 tests/node/*.test.mjs
node tests/node/assistant-agent-benchmark.mjs
node tests/node/assistant-agent-benchmark.mjs --bursts-only --bursts=1,2,5,8
```

El segundo comando usa Granite real y una base sintética temporal en memoria. Emite una línea JSON por escenario con resultado, rondas, consultas y latencias de carga, procesamiento del contexto, generación, herramientas, validación y total. Si Node no está en el PATH en Windows, usa el ejecutable configurado por `Iniciar.cmd`.

El caso de aceptación detectó **COP 78.000.000 → COP 63.000.000**, **−19,23 %**, con un aporte de **60 %** del producto A. Contrastó **105 → 82** compradores y **61,90 %** de retención. La cifra de **18 → 29** clientes corresponde a estimaciones guardadas sobre el umbral exploratorio de 50 % en el fixture. El agente señaló que faltaba verificar el cruce entre riesgo y compradores ausentes. Los casos sintéticos no establecen calidad operativa ni desempeño predictivo sobre datos de la empresa.

La suite Node aprobó 113 pruebas. La prueba de Chrome se ejecutó por separado y también aprobó. Usó una base aislada y verificó el asistente, sus filtros de seguimiento, historial y auditoría con la interfaz existente.

| Escenario con Granite ya cargado | Duración total | Inferencias | Herramientas |
| --- | ---: | ---: | ---: |
| Seguimiento a septiembre | 1,52 s | 1 | 1 |
| Ranking de recencia | 1,73 s | 1 | 1 |
| Ventas por ciudad | 3,18 s | 1 | 1 |
| Conteo de ventas confirmadas | 3,19 s | 1 | 1 |
| Investigación de la caída de ventas | 6,12 s | 2 | 5 |

La investigación utilizó 3.671 tokens de entrada y 87 generados en la planificación. La síntesis utilizó 960 de entrada y 47 generados. Las herramientas tardaron entre 8 y 22 ms cada una en la base en memoria. Son mediciones de una ejecución local. El tamaño del contexto y la carga del equipo influyen en el tiempo.

La primera consulta de octubre desde la caché de Granite vacía tardó **23,73 s**. Ollama reportó **13,03 s de carga**, **8,72 s de procesamiento del contexto** y **1,74 s de generación**. La medición anterior había alcanzado un plazo de 21 s y devuelto el resultado guiado. La versión final amplía el plazo inicial para admitir la carga fría.

La extensión pasó **20 de 20 casos** con Granite local y datos sintéticos. Incluyó seguimiento por entidad y fecha, gráfico de tendencia, cambio de tipo de gráfico, pronóstico por producto, reactivación, documentación y cortes de riesgo. Dos comprobaciones adicionales verificaron la etiqueta de evidencia completa y la de corte faltante. La investigación de caída de ventas tardó **6,90 s** y entregó cuatro evidencias y tres hipótesis verificables. El gráfico mensual tardó **2,79 s** y el cambio a barras tardó **12 ms**.

En la regresión de la extensión aprobaron **110 pruebas de Node** de asistente, historial, permisos y API. La prueba de Chrome con PostgreSQL en memoria también aprobó. La visualización se comprobó en escritorio y móvil, con teclado, cursor, toque, temas claro y oscuro y datos faltantes.

| Solicitudes simultáneas | P95 de las admitidas | Admitidas |
| ---: | ---: | ---: |
| 1 | 4,32 s | 1 |
| 2 | 8,31 s | 2 |
| 5 | 20,90 s | 5 |
| 8 | 21,13 s | 5 |

Las 13 admitidas devolvieron los importes esperados. En la ráfaga de ocho, tres recibieron HTTP 429 por el límite de concurrencia. El rendimiento observado fue de aproximadamente 0,24 consultas por segundo en las ráfagas. Granite ya estaba cargado. Durante la medición, la tarjeta alcanzó 2.404 MiB de VRAM de 4.096 MiB y 93 % de utilización de GPU, con 2.391 MiB atribuidos al modelo por Ollama. El pico muestreado de RAM del equipo fue de 16.746 MiB sobre 22.404 MiB. Los procesos de Ollama registraron 63 MiB de memoria residente y un pico de 1,9 % de CPU del host en esa muestra. Los percentiles describen ráfagas pequeñas en este equipo.

## Límites y reversión

La variación observada y los aportes ayudan a priorizar indagaciones. El diagnóstico de causa raíz requiere evidencia adicional. El riesgo histórico depende de la fecha, versión, horizonte y cobertura guardada. El umbral de 50 % de una comparación exploratoria es un parámetro de consulta. La detección estadística de anomalías se limita a series de meses cerrados con cobertura y dispersión observables. Los casos que dependen de pagos, inventario físico, TRM oficial o pedidos reales requieren sus fuentes autorizadas.

Para volver al flujo anterior sin tocar PostgreSQL, arranca la aplicación local con `GREEN_ASSISTANT_ENGINE=guided`. En Windows, `GREEN_ASSISTANT_ENGINE=llama` selecciona el motor portátil anterior si está instalado. Los chats y la auditoría conservan su esquema. La eliminación de esa variable vuelve a seleccionar Ollama por defecto.

## Archivos

| Área | Archivos |
| --- | --- |
| Orquestación, motor y herramientas | `src/assistant/assistant-agent.mjs`, `src/assistant/assistant-agent-runtime.mjs`, `src/assistant/assistant-agent-tools.mjs` |
| Validación, memoria, presentación y recuperación | `src/assistant/assistant-agent-memory.mjs`, `src/assistant/assistant-agent-presentation.mjs`, `src/assistant/assistant-agent-scope.mjs`, `src/assistant/assistant.mjs`, `src/assistant/assistant-domain.mjs`, `src/assistant/assistant-gold-plan.mjs`, `src/assistant/assistant-knowledge.mjs`, `src/assistant/assistant-runtime.mjs` |
| API, historial y lecturas Gold | `src/server.mjs`, `src/database/assistant-history.mjs`, `src/database/warehouse.mjs`, `src/assistant/assistant-gold-analysis.mjs`, `src/assistant/assistant-prediction-evidence.mjs` |
| Interfaz | `public/app.js`, `public/styles.css` |
| Pruebas y benchmark | `tests/node/assistant-agent.test.mjs`, `tests/node/assistant-agent-runtime.test.mjs`, `tests/node/assistant-agent-tools.test.mjs`, `tests/node/fixtures/assistant-agent-fixture.mjs`, `tests/node/fixtures/assistant-benchmark-resources.mjs`, `tests/node/assistant-agent-benchmark.mjs` |
| Documentación | `README.md`, `docs/ASISTENTE_2_0.md`, `docs/CONOCIMIENTO_ASISTENTE.md` |
