# Green Intelligence

Plataforma interna de operación comercial, Data Warehouse Medallion en PostgreSQL, modelos predictivos en Python y asistente analítico (**Agent 2.1**) con verificación estricta sobre datos autorizados. Los registros incluidos en el repositorio corresponden a un escenario sintético de prueba.

> **Estado del MVP:** Incluye servidor HTTP/API en Node.js, interfaz web SPA sin dependencias de compilación, clúster PostgreSQL local embebido (Windows x64) o externo, canalización Medallion (`bronze` → `silver` → `dw`), entrenamiento/inferencia con `scikit-learn` y asistente conversacional híbrido (**Gemini / OpenAI** + respaldo automático local con **Ollama**).

---

## Tabla de contenido

- [Arquitectura general](#arquitectura-general)
- [Características principales](#características-principales)
- [Estructura del proyecto](#estructura-del-proyecto)
- [Requisitos e instalación](#requisitos-e-instalación)
- [Variables de entorno](#variables-de-entorno)
- [Inicio local en Windows, Linux y macOS](#inicio-local-en-windows-linux-y-macos)
- [Compartir el piloto por Cloudflare desde Windows](#compartir-el-piloto-por-cloudflare-desde-windows)
- [Roles, permisos y operación](#roles-permisos-y-operación)
- [Informes por área](#informes-por-área)
- [Data Warehouse y pronóstico](#data-warehouse-y-pronóstico)
- [Asistente de análisis (Agent 2.1)](#asistente-de-análisis-agent-21)
- [Seguridad y privacidad](#seguridad-y-privacidad)
- [Comprobaciones y pruebas](#comprobaciones-y-pruebas)
- [Persistencia, respaldos y publicación en GitHub](#persistencia-respaldos-y-publicación-en-github)

---

## Arquitectura general

```mermaid
flowchart LR
  UI["Interfaz Web SPA<br/>(public/)"] <-->|HTTP JSON / NDJSON| API["Servidor HTTP + RBAC<br/>(src/server.mjs · src/core/)"]

  subgraph BACKEND["Backend integrado (un solo servidor local)"]
    API <-->|"JSON stdin/stdout<br/>(execFile bajo demanda)"| PY["Motor Analítico y ML Python<br/>(src/python/ · scikit-learn)"]
    API <-->|Orquestación y herramientas| AG["Asistente Agent 2.1<br/>(src/assistant/)"]
  end

  API <-->|"SQL transaccional<br/>(operación + guarda ML en dw)"| PG["PostgreSQL 18<br/>green_intelligence · bronze · silver · dw"]
  AG -->|Consultas READ ONLY| PG
  AG -->|Planificación / Síntesis| LLM["Proveedor externo opcional<br/>(Gemini / OpenAI)"]
  AG -->|Respaldo local automático| OLL["Ollama local<br/>(127.0.0.1:11434)"]
```

- **Backend web (`Node.js` sin frameworks externos):** servidor HTTP nativo con validación estricta de origen, cabecera `Host`, cookies seguras `HttpOnly` y verificación RBAC por endpoint y por turno del asistente.
- **Capa de datos (`PostgreSQL`):** esquema operativo `green_intelligence` y tres esquemas analíticos (`bronze`, `silver`, `dw`).
- **Analítica y ML (`Python`):** pronóstico de ventas semanales, recompra a 30 días, riesgo de inactividad comercial, monitoreo de estabilidad/Brier y cálculo de resultados mensuales con costo ponderado acumulado.
- **Asistente (`Agent 2.1`):** arquitectura por objetivos, presupuesto acotado de herramientas SQL de solo lectura en Gold, validación anti-alucinación para síntesis generada por el modelo, memoria conversacional filtrada por rol y fallback automático a Ollama local.

---

## Características principales

| Módulo | Capacidades incluidas |
| --- | --- |
| **Operación diaria** | Gestión de clientes, productos, proveedores, ventas confirmadas, compras confirmadas y conteos/movimientos de inventario. |
| **Importación Excel** | Carga masiva de `.xlsx` (hasta 5 MB) con mapeo de columnas, vista previa de cambios/errores y auditoría por fila y hoja. |
| **Panel e Informes** | KPIs con rango `Desde–Hasta`, comparativo COP/USD usando TRM simulada, desgloses por área (Comercial, Finanzas, Operaciones, Consolidado) e impresión/PDF. |
| **Data Warehouse Medallion** | Trazabilidad por lote en `bronze`, vistas tipadas en `silver` y modelo dimensional/hechos en `dw` (`Gold`), refrescable transaccionalmente con `dw.refrescar()`. |
| **Modelos predictivos (ML)** | Gradient Boosting (ventas semanales por producto), Random Forest (recompra a 30 días) y Regresión Logística regularizada (inactividad comercial) con monitoreo de deriva. |
| **Asistente Agent 2.1** | Conversación natural corporativa, resumen ejecutivo adaptado al rol, ganancias y pérdidas mensuales con gráfico multiserie, cobertura de datos Gold, análisis multianual, rankings/cohortes/riesgo y auditoría de chats. |
| **Control de acceso (RBAC)** | Roles `Administración`, `Operaciones`, `Comercial`, `Finanzas` y roles personalizados, además de vistas previas de solo lectura por rol o por usuario. |

---

## Estructura del proyecto

| Ruta | Contenido |
| --- | --- |
| `server.mjs`, `Iniciar.cmd` y `Compartir-Cloudflare.ps1` | Punto de entrada HTTP, lanzador local Windows y automatización de túnel temporal Cloudflare. |
| `package.json` y `requirements-ml.txt` | Metadatos del paquete Node, dependencias PostgreSQL (`pg`) y versión fijada de ML (`scikit-learn==1.8.0`). |
| `.env.example` y `.gitignore` | Plantilla documentada de variables de entorno y exclusión de secretos, binarios, datos locales y cachés. |
| `src/server.mjs` y `src/project-paths.mjs` | Enrutador REST/NDJSON, cabeceras de seguridad, CORS/CSRF, túnel Cloudflare/Caddy y resolución de rutas. |
| `src/core/` | Autenticación y sesiones (`auth.mjs`), servicio de negocio (`service.mjs`), reportes (`reporting.mjs`) y proveedores (`suppliers.mjs`). |
| `src/database/` | Esquema operativo/analítico (`postgres-storage.mjs`, `warehouse.sql`), clúster local (`postgres-local.mjs`) e historial/auditoría del asistente (`assistant-history.mjs`). |
| `src/imports/` | Importación de libros Excel (`workbook-import.mjs`) y carga de fixtures CSV (`fixture-import.mjs`). |
| `src/assistant/` | Orquestador Agent 2.1 (`assistant-agent.mjs`), runtime Gemini/OpenAI/Ollama (`assistant-agent-runtime.mjs`), herramientas Gold (`assistant-agent-tools.mjs`), analítica especializada (`assistant-agent-analytics-*.mjs`), objetivos, memoria, alcance, síntesis verificada, proveedor UI (`assistant-provider.mjs`) y modo guiado (`assistant.mjs`). |
| `src/python/` | Cálculos mensuales/ML (`analytics.py`, `forecast.py`, `purchase_forecast.py`, `inactivity_forecast.py`, `churn_forecast.py`, `customer_features.py`, `customer_model.py`, `model_monitoring.py`, `workbook-import.py`). |
| `public/` | Interfaz SPA (`index.html`, `app.js`, `theme.js`, `styles.css` y activos gráficos en `public/brand/`). |
| `database/` | DDL inicial (`postgres.sql` y `warehouse.sql`). |
| `data/fixtures/01_Datos/` | Seis CSV sintéticos del piloto (`clientes.csv`, `compras.csv`, `productos.csv`, `proveedores.csv`, `trm_prueba.csv`, `ventas.csv`). |
| `tests/` | Suites unitarias y de integración en Node.js (`tests/node/`), pruebas de aceptación/oráculos/regresión y pruebas en Python (`tests/python/`). |
| `docs/` | Documentación técnica y funcional: [Asistente 2.0](docs/ASISTENTE_2_0.md), [Conocimiento del asistente](docs/CONOCIMIENTO_ASISTENTE.md) y [Reglas y aceptación](docs/REGLAS_Y_ACEPTACION.md). |

El entorno local guarda la base PostgreSQL, credenciales autogeneradas, configuración cifrada/local de proveedor de IA, logs de túneles y dependencias de ML dentro de `.local/`. El archivo `.gitignore` excluye `.local/`, `node_modules/`, `__pycache__/`, `.env*` (conservando `.env.example`), volcados `.dump`, modelos `.gguf` y claves/certificados.

---

## Requisitos e instalación

1. **Node.js 22 o posterior** (necesario para pruebas, `AbortSignal.any`, `Response.json` y WebSocket nativo).
2. **Python 3.11 o posterior** (para cálculos en `src/python/` y modelos ML).
3. **PostgreSQL:**
   - En **Windows x64**, `npm ci` instala automáticamente `@embedded-postgres/windows-x64` (`18.6.0-beta.19`).
   - En **Linux / macOS** (o PostgreSQL ya instalado), define `GREEN_DB_URL` o `GREEN_PG_BIN`.
4. **Ollama (opcional, recomendado para respaldo offline):** ejecuta Ollama localmente (`http://127.0.0.1:11434`) y descarga un modelo de chat como `granite4:3b`.
5. **Cloudflared (opcional):** necesario únicamente para exponer un enlace HTTPS temporal con `Compartir-Cloudflare.ps1`.

### Pasos de instalación tras clonar el repositorio

```powershell
git clone <URL_DEL_REPOSITORIO>
cd "Green Intelligence"
npm ci
```

Instala los paquetes Python para ML en `.local/ml-packages`:

```powershell
python -m pip install --only-binary ':all:' --target .local/ml-packages -r requirements-ml.txt
```

*(Para habilitar la importación de archivos `.xlsx` con Python del sistema, instala también `openpyxl==3.1.5` en ese entorno o añade `openpyxl==3.1.5` al directorio de paquetes).*

Si deseas contar con modelo local en Ollama:

```powershell
ollama pull granite4:3b
```

Opcionalmente copia `.env.example` a `.env` si vas a personalizar puertos o rutas (recuerda que el servidor Node lee las variables del entorno del proceso).

---

## Variables de entorno

| Variable | Valor por defecto | Descripción |
| --- | --- | --- |
| `PORT` | `3210` | Puerto HTTP local de la aplicación. |
| `GREEN_DB_URL` | — | Cadena de conexión a un PostgreSQL externo (omite el clúster local embebido). |
| `GREEN_PG_BIN` | — | Ruta a la carpeta `bin` de PostgreSQL (`initdb`, `pg_ctl`) si no se usa `@embedded-postgres/windows-x64`. |
| `GREEN_PG_PORT` | `55432` | Puerto TCP loopback del clúster PostgreSQL local embebido. |
| `GREEN_STATE_FILE` | `.local/state.json` | Archivo legado opcional para migración única hacia PostgreSQL si la base está vacía. |
| `GREEN_FIXTURES` | `data/fixtures/01_Datos` | Carpeta con los CSV sintéticos iniciales (`01_Datos`). |
| `GREEN_NODE` / `GREEN_PYTHON` | Autodetectados | Rutas explícitas a `node.exe` y `python.exe` usadas por `Iniciar.cmd` y el servicio. |
| `GREEN_ASSISTANT_ENGINE` | `ollama` | Motor del asistente (`ollama`, `guided` o `llama`). |
| `GREEN_ASSISTANT_URL` | `http://127.0.0.1:11434` | URL HTTP local (loopback) del servidor Ollama. |
| `GREEN_ASSISTANT_MODEL` | `granite4:3b` | Modelo local esperado en Ollama. Si no está fijado por env y falta `granite4:3b`, busca otro modelo local en `/api/tags`. |
| `GREEN_ASSISTANT_CONTEXT` | `4096` | Ventana de contexto (`num_ctx`) enviada a Ollama (`512`–`32768`). |
| `GREEN_ASSISTANT_KEEP_ALIVE` | `30m` | Tiempo de retención del modelo en memoria de Ollama. |
| `GREEN_PUBLIC_ORIGIN` | — | Origen HTTPS exacto (sin barra final) permitido cuando se expone detrás de Cloudflare o Caddy. |
| `GREEN_PUBLIC_PROXY` | `cloudflare` | Proxy inverso esperado (`cloudflare` usa `cf-connecting-ip`; `caddy` usa `x-green-client-ip`). |
| `GREEN_PGLITE_MODULE` | — | Ruta absoluta a `@electric-sql/pglite/dist/index.js` para ejecutar la suite completa de pruebas en memoria. |
| `GREEN_CHROME` | — | Ruta al ejecutable de Google Chrome para `npm run test:browser`. |

> Las credenciales de proveedores externos (**Gemini** u **OpenAI**) se configuran desde la interfaz web (**Administración → Proveedor del asistente**) y se almacenan localmente en `.local/assistant-runtime/openai-provider.json` (excluido de Git).

---

## Inicio local en Windows, Linux y macOS

En Windows, desde la carpeta raíz:

```powershell
.\Iniciar.cmd
```

En Linux / macOS (con PostgreSQL accesible en `GREEN_DB_URL`):

```bash
export GREEN_DB_URL="postgresql://usuario:clave@127.0.0.1:5432/green_intelligence"
npm start
```

Abre **http://127.0.0.1:3210**. El lanzador `Iniciar.cmd` busca Node y Python en los ejecutables locales de Codex y en el `PATH`. Puedes indicar rutas distintas con `GREEN_NODE` y `GREEN_PYTHON`, y elegir un puerto con `PORT`.

El arranque normal usa **PostgreSQL**. En este equipo, la app inicia su clúster dedicado en `127.0.0.1:55432`, con datos en `.local/postgresql/data`. Si la base todavía está vacía, se migra `.local/state.json` una sola vez. Si ese archivo falta, se cargan los CSV sintéticos de `data/fixtures/01_Datos/`. El corte inicial del ejercicio es **31 de octubre de 2026**.

En el primer acceso a una base sin cuentas, elige tu usuario, nombre y contraseña en **Crear administrador**. Las cuentas existentes se conservan al migrar. **Usuarios** permite crear cuentas, asignar roles, cambiar contraseñas e inactivar cuentas. La cláusula de último administrador garantiza que quede una cuenta activa con ese rol. Las sesiones duran ocho horas y se conservan tras reiniciar el servidor.

---

## Compartir el piloto por Cloudflare desde Windows

### Opción rápida (script incluido)

El repositorio incluye [Compartir-Cloudflare.ps1](Compartir-Cloudflare.ps1), que inicia `cloudflared`, detecta automáticamente la URL temporal `https://*.trycloudflare.com` y levanta una instancia configurada con `GREEN_PUBLIC_ORIGIN` (por defecto en el puerto `3212` para no interferir con `3210` mientras comparte la misma base PostgreSQL):

```powershell
.\Compartir-Cloudflare.ps1
# o bien:
npm run share:cloudflare
```

### Opción manual paso a paso

1. Desde la dirección local, prepara las cuentas individuales que usarán los invitados. El alta del primer administrador se hace desde el equipo servidor.
2. Descarga [cloudflared para Windows](https://developers.cloudflare.com/tunnel/downloads/#windows) y abre PowerShell en la carpeta donde guardaste `cloudflared.exe`.

   ```powershell
   .\cloudflared.exe tunnel --url http://127.0.0.1:3210
   ```

3. Mantén esa ventana abierta. Copia la URL HTTPS que imprime Cloudflare, detén el servidor web local y vuelve a iniciarlo desde la carpeta del proyecto con esa URL exacta, sin barra final:

   ```powershell
   $env:GREEN_PUBLIC_ORIGIN = 'https://url-generada.trycloudflare.com'
   .\Iniciar.cmd
   ```

4. Prueba el enlace desde otra red. Cualquier persona con el enlace puede abrir la página de inicio de sesión y acceder con su cuenta del MVP. Mantén el PC, la aplicación y el túnel en ejecución mientras dure la prueba. Al crear un túnel temporal nuevo, actualiza `GREEN_PUBLIC_ORIGIN` con la URL nueva.

Node y PostgreSQL se mantienen escuchando únicamente en loopback (`127.0.0.1`). Conserva el host público en Cloudflare y deja `HTTP Host Header` sin sobrescribir. Para una instalación con Caddy directo, establece `GREEN_PUBLIC_PROXY=caddy` en vez del modo Cloudflare predeterminado y configura Caddy para sobrescribir `X-Green-Client-IP` con la IP de la conexión. [Quick Tunnels de Cloudflare](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) · [Configuración del host de origen](https://developers.cloudflare.com/tunnel/reference/origin-parameters/#httphostheader)

---

## Roles, permisos y operación

### Permisos provisionales del piloto

| Rol | Consultas | Operaciones autorizadas |
| --- | --- | --- |
| Administración | Todos los módulos, Usuarios, Auditoría general y Auditoría de chats | Todas las operaciones, importación de Excel, decisiones de pedidos, configuración del proveedor de IA y contingencia manual de TRM simulada. |
| Operaciones | Tablero, informes, asistente, pronóstico, catálogos, ventas, compras, inventario y seguimiento | Registrar y editar clientes, productos, ventas, compras e inventario. Eliminar existencias. |
| Comercial | Informes, asistente, clientes, productos, ventas, inventario, sugerencias, seguimiento, predicción de recompra y riesgo de inactividad | Registrar y editar clientes y ventas. Confirmar o descartar sugerencias. |
| Finanzas | Tablero, informes, asistente, pronóstico, registros operativos y Auditoría general | Registrar y corregir ventas, compras y proveedores. Aplicar contingencia manual de TRM simulada. |

La autorización se verifica en la API en cada petición. Las operaciones nuevas registran el usuario en auditoría. La matriz se adopta para la prueba sintética y requiere validación de los responsables antes del uso empresarial.

**Administración → Roles** permite ajustar los módulos de consulta. **Informes sin panel general** habilita la consulta e impresión de los indicadores autorizados. En las respuestas de **Ventas** y **Compras**, los campos de tasa, origen de la tasa y motivo de contingencia se incluyen solo para cuentas con **TRM registrada**. La moneda original y los importes de la operación siguen disponibles para quien tenga acceso a la operación. El rango de tasas aplicadas en Informes también requiere ese permiso.

**Ver como rol**, en Roles, y **Ver como usuario**, en Usuarios, abren una vista previa de solo consulta con los módulos y datos que permiten los accesos seleccionados. **Salir de vista previa** vuelve a Administración. En el formulario de Usuarios, **Copiar acceso de** asigna el rol de otra cuenta activa. Cada cuenta conserva su identidad, sus credenciales y su historial personal.

### Proveedores y compras

En **Operación → Proveedores**, registra un proveedor con su nombre y un código opcional. **Ver compras** abre las operaciones vinculadas a ese código si tu rol tiene acceso a Compras. Administración puede eliminar un proveedor del catálogo; sus compras siguen visibles en **Compras** y la eliminación queda registrada en **Auditoría**. Las compras anteriores conservan el nombre con el que se registraron y la actualización o importación de Excel enlaza coincidencias con el catálogo.

### Importar el Excel consolidado

Entra con una cuenta de Administración y abre **Importar Excel**. Carga el `.xlsx`, elige la hoja y el destino, y revisa las columnas propuestas (límite de archivo: 5 MB). Si el libro contiene varias hojas, importa primero clientes y productos.

**Validar y previsualizar** muestra registros nuevos, actualizados, sin cambios y con errores. Selecciona **Actualizar registros con la misma clave** para autorizar cambios sobre claves existentes. **Confirmar importación** guarda la hoja completa solo si está validada, registrando usuario, archivo, hoja y fila en auditoría.

---

## Informes por área

El **Panel general** abre al iniciar sesión si el rol tiene acceso. Sus tarjetas de ventas, compras y clientes y la tabla de ventas recientes admiten un rango inclusivo **Desde–Hasta** en formato **DD/MM/AAAA** (si **Desde** queda vacío, inicia el primer día del mes elegido). **Ver informe** e **Imprimir informe** conservan rango y filtros para exportar o imprimir en PDF.

El selector **Moneda** alterna los importes entre COP y USD usando la TRM simulada guardada en cada operación (si falta alguna tasa, se identifica la operación y los agregados se marcan como parciales).

- **Comercial:** facturación por cliente, ciudad o producto, clasificación y seguimiento de clientes.
- **Finanzas:** importes de ventas y compras confirmadas, agrupación por moneda original y, con **TRM registrada**, el rango de tasas simuladas aplicadas a operaciones en USD.
- **Operaciones:** saldos de inventario al corte, compras por proveedor y estado de sugerencias, distinguiendo faltantes, saldos en cero y productos sin datos.
- **Consolidado:** reúne todas las áreas autorizadas para el rol.

---

## Data Warehouse y pronóstico

Al arrancar con PostgreSQL, [warehouse.sql](database/warehouse.sql) instala los tres esquemas analíticos junto al esquema operativo `green_intelligence`.

| Esquema | Contenido |
| --- | --- |
| `bronze` | `cargas` registra la revisión operativa, la fuente y la fecha de extracción. `registros` conserva la copia JSON de clientes, productos, ventas, compras y observaciones de stock de cada revisión cargada, incluida la referencia a archivo y fila de origen cuando existe. |
| `silver` | Vistas tipadas de los cinco conjuntos de Bronze. Conservan las claves, la procedencia y los estados ya validados por el MVP, y permiten consultar una revisión específica. |
| `dw` | Dimensiones de fecha, cliente y producto, hechos de venta, compra y observación de inventario, y resultados del pronóstico. Los hechos guardan el estado de las operaciones y el importe exacto en COP con la TRM simulada aplicada. El informe filtra confirmadas al corte y redondea los totales. |

**Panel general** e **Informes** actualizan Gold al consultar si cambió la revisión operativa. También se puede ejecutar `SELECT dw.refrescar();` desde PostgreSQL. La carga completa es transaccional y repetible por revisión.

Instala las dependencias de ML con Python 3.11 o posterior desde la carpeta de la aplicación. Usa el mismo ejecutable que usa `Iniciar.cmd`.

```powershell
python -m pip install --only-binary ':all:' --target .local/ml-packages -r requirements-ml.txt
```

Abre **Análisis → Predicciones**. Busca por nombre o código y elige un cliente o producto. Al consultar un cliente elegible, la ficha aplica los modelos entrenados a sus días de compra confirmada usando un modelo entrenado hasta el corte elegido. Con una cuenta de Administración, **Entrenar modelos de clientes** ajusta el bosque de recompra y la regresión de inactividad comercial al corte elegido y guarda parámetros y evaluación en `dw.modelos_cliente`.

- **Ventas por producto** está disponible con el permiso de Informes. El promedio de las últimas 12 semanas completas estima las cuatro siguientes. [El modelo de árboles con gradient boosting](src/python/forecast.py) usa cantidades recientes, frecuencia de ventas y calendario con hasta 104 semanas. La ficha del producto muestra sus dos pronósticos y el error histórico comparado con el promedio de 4 semanas.
- **Recompra a 30 días** está disponible para Administración y Comercial. [El bosque aleatorio](src/python/purchase_forecast.py) estima la probabilidad de observar una compra para clientes activos con compras en al menos tres fechas distintas al corte. La evaluación guardada en Gold compara Brier, precisión promedio y compras observadas entre los 20 primeros de cada corte con referencias de prevalencia histórica y recencia y frecuencia en 90 días. Cada probabilidad de recencia y frecuencia se suaviza con 30 observaciones equivalentes de la prevalencia de entrenamiento.
- **Riesgo de inactividad comercial** está disponible para Administración y Comercial. [La regresión logística regularizada](src/python/inactivity_forecast.py) estima la probabilidad de que un cliente llegue a dos ciclos habituales sin una compra confirmada. Se requieren al menos tres fechas distintas con compras. El ciclo es la mediana de hasta los últimos cinco intervalos entre compras. La ficha muestra el porcentaje y los días hasta el umbral individual. Si el cliente ya alcanzó el umbral, presenta esa situación observada. La regla de dos ciclos es provisional y queda por validar con Comercial. El estado administrativo del cliente se gestiona en su catálogo.

Los modelos se entrenan desde Silver y guardan una ejecución por revisión, fecha de corte y versión en `dw.ejecucion_pronostico` y en `dw.pronostico_ventas`, `dw.pronostico_recompra`, `dw.pronostico_fuga` y `dw.inferencias_cliente`.

### Monitoreo y reentrenamiento

**Análisis → Monitoreo de modelos** está disponible para Administración. Compara a los clientes elegibles del corte operativo actual con los del lote de Silver usado al entrenar cada modelo de clientes (requiere al menos 30 clientes elegibles por corte; señala vigilancia desde 15 puntos porcentuales de cambio y revisión desde 25). El Brier observado mide predicciones cuyo horizonte ya terminó (30 días para recompra o umbral individual para inactividad).

La tarjeta de **Pronóstico de ventas por producto** muestra su última ejecución guardada, cobertura y error absoluto medio (MAE) de los promedios de 12 y 4 semanas y de Gradient Boosting. **Reentrenar** ejecuta solo el modelo elegido y conserva las versiones anteriores.

---

## Asistente de análisis (Agent 2.1)

Abre **Análisis → Asistente** para consultar la capa Gold con lenguaje natural adaptado estrictamente a los permisos del usuario conectado.

### Arquitectura de modelos y respaldo automático

1. **Proveedor externo opcional (Gemini u OpenAI):** configurable desde la interfaz web en **Administración → Proveedor del asistente**. El adaptador sanitiza automáticamente esquemas JSON para Gemini, normaliza respuestas y argumentos opcionales, y clasifica errores (`busy`, `timeout`, `invalid_request`, `invalid_response`, etc.).
2. **Respaldo automático en Ollama local:** cuando no hay proveedor externo o cuando el proveedor externo falla/agota cuota (HTTP 429 con enfriamiento automático de `120 s`), el adaptador recurre automáticamente a Ollama en `http://127.0.0.1:11434`. Si el modelo por defecto (`granite4:3b`) no está descargado y `GREEN_ASSISTANT_MODEL` no se forzó manualmente, el servidor inspecciona `/api/tags` y selecciona automáticamente otro modelo de chat local disponible (ignorando modelos `:cloud` o de embeddings).
3. **Recuperación determinista:** si tanto el proveedor externo como Ollama fallan ante una consulta analítica clara (p. ej. ganancias y pérdidas mensuales o resumen ejecutivo de un año), el orquestador ejecuta las herramientas verificadas autorizadas y entrega los resultados tabulares y gráficos con explicación explícita de la limitación.

### Capacidades clave de Agent 2.1

- **Resumen ejecutivo adaptado al rol (`analizar_resumen_negocio`):** ventas, ticket promedio, compradores, proveedor/producto líder, compras, inventario y alertas de riesgo según las fuentes permitidas para el rol (`admin`, `finance`, `operations`, `commercial` o roles personalizados).
- **Ganancias y pérdidas brutas por mes (`analizar_resultados_mensuales`):** usa el costo promedio ponderado acumulado por producto hasta cada venta (coherente con `src/python/analytics.py`) y genera una gráfica multiserie de 4 series en COP.
- **Cobertura temporal y rangos multianuales (`consultar_cobertura_datos`):** verifica qué fechas reales existen en Gold por fuente, soporta rangos combinados entre años (como `2025 y 2026`) y explica con claridad cuándo un corte inicia por calendario (`01/01`) frente a la primera transacción real cargada.
- **Conversación natural y capacidades por rol:** responde saludos, acuses (`"Okey"`, `"Perfecto"`, `"Todo bien gracias"`), preguntas sobre qué puede hacer según el rol (`"Okey y que puedes hacer?"`) y conversación corporativa libre sin generar tablas o análisis no solicitados, bloqueando además respuestas generadas con cifras inventadas sin herramienta.
- **Memoria conversacional segura:** conserva preferencias de gráfico/estilo, última entidad consultada, referencias a hallazgos previos y los últimos turnos recientes (`conversacion_reciente`), revalidando permisos RBAC en cada turno y sin exponer cifras crudas.
- **Límites honestos y fallbacks claros:** informa explícitamente cuando se consulta una dimensión o fuente no integrada (p. ej. ventas por vendedor/sucursal, ventas por proveedor, cartera/tesorería/devoluciones/nómina/impuestos) o un módulo restringido para el rol, indicando qué sí puede consultar.

Los detalles de implementación, benchmark y reversión (`GREEN_ASSISTANT_ENGINE=guided`) están documentados en [Green Intelligence Agent 2.0](docs/ASISTENTE_2_0.md).

### Historial y auditoría de chats

**Nueva conversación** inicia un hilo nuevo y **Historial** permite retomar conversaciones propias guardadas en PostgreSQL para los permisos vigentes. **Administración → Auditoría de chats** permite revisar intercambios activos o eliminados.

---

## Seguridad y privacidad

- **RBAC estricto en servidor:** cada ruta HTTP y cada herramienta del asistente valida permisos en servidor con los permisos vigentes de la base de datos.
- **Consultas analíticas de solo lectura:** el acceso a Gold se ejecuta mediante transacciones `READ ONLY` y SQL parametrizado con listas blancas de medidas, dimensiones y filtros.
- **Aislamiento de secretos:** las credenciales de PostgreSQL local (`.local/postgresql/credentials.json`) y las claves de Gemini/OpenAI (`.local/assistant-runtime/openai-provider.json`) se guardan exclusivamente bajo `.local/` (excluido de Git) y se redactan en registros de error.
- **Protección web:** cookies `HttpOnly` / `SameSite`, validación de `Host`, `Origin` y `Sec-Fetch-Site`, CSP restrictiva (`default-src 'self'`) y validación de `GREEN_PUBLIC_ORIGIN` HTTPS cuando se usa túnel inverso.

---

## Comprobaciones y pruebas

### Pruebas unitarias en Windows / Linux

```powershell
# Pruebas estándar de Node (sin PGlite)
npm test

# Pruebas de Python sin dependencias ML externas
$env:PYTHONPATH = 'src/python'
python -B -m unittest discover -s tests/python -p 'analytics_test.py'
```

Con las dependencias de ML instaladas en `.local/ml-packages`, añade ese directorio a `PYTHONPATH` (`;` en Windows, `:` en Linux/macOS):

```powershell
$env:PYTHONPATH = 'src/python;.local/ml-packages'
python -B -m unittest discover -s tests/python -p '*_test.py'
```

### Suite completa del asistente, API web e historial (con PGlite en memoria)

Instala `@electric-sql/pglite@0.3.15` (o usa la copia en `.local/pglite-test`) y define `GREEN_PGLITE_MODULE`:

```powershell
$env:GREEN_PGLITE_MODULE = (Resolve-Path '.\node_modules\@electric-sql\pglite\dist\index.js').Path
npm run test:assistant
node --test tests/node/postgres-storage.test.mjs tests/node/workbook-import.test.mjs tests/node/assistant-history.test.mjs tests/node/auth.test.mjs
```

### Oráculos, regresión y pruebas de navegador

```powershell
npm run test:acceptance
node tests/node/assistant-agent-acceptance.mjs --pack=regression --mock

# Prueba E2E con Chrome
$env:GREEN_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm run test:browser
```

---

## Persistencia, respaldos y publicación en GitHub

### Respaldos de PostgreSQL

Para respaldar el clúster local (`127.0.0.1:55432`) y probar su restauración en una base limpia:

```powershell
pg_dump -h 127.0.0.1 -p 55432 -U green_app --format=custom --schema=green_intelligence --schema=bronze --schema=silver --schema=dw --file=green-intelligence.dump --dbname=green_intelligence
pg_restore -h 127.0.0.1 -p 55432 -U green_app --exit-on-error --single-transaction --no-owner --dbname=green_restore green-intelligence.dump
```

La base instalada conserva histórico en PostgreSQL con `green_app`, carga inicial en `green_intelligence` desde `GREEN_STATE_FILE`/`.local/state.json` o `data/fixtures/01_Datos/`, e inventario calculado con compras confirmadas, ventas confirmadas y conteos físicos. La TRM continúa siendo simulada por decisión del piloto.

### Subir a GitHub

El directorio raíz ya excluye `.local/`, `node_modules/`, credenciales y artefactos locales mediante `.gitignore`. Desde un repositorio limpio en la rama `main`:

```powershell
git remote add origin https://github.com/<tu-usuario>/<tu-repositorio>.git
git push -u origin main
```
