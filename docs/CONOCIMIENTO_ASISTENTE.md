# Glosario y procedimientos de Green Intelligence

## Facturación confirmada y ticket promedio

La facturación suma el importe neto de ventas confirmadas en el periodo seleccionado. El indicador Gold en COP utiliza la TRM guardada en cada operación en USD. El piloto utiliza TRM simulada. La compra a proveedores tiene su propio importe y se mide por separado.

El ticket promedio divide la facturación por la cantidad de registros confirmados. Si una factura contiene varias líneas registradas, cada línea cuenta como un registro. Para contar compradores se usa un código de cliente distinto por periodo. Para calcular utilidad por venta se necesita el costo de la mercancía asociado a cada venta.

## Compradores, recencia y reactivación

La recencia es el número de días entre la última compra confirmada y el corte. El estado activo del catálogo se administra desde Clientes. Un comprador ausente en un periodo puede comprar de nuevo.

La retención compara compradores presentes en ambos periodos con los del periodo anterior. Para estudiar reactivación se usan dos periodos consecutivos. Un comprador reactivado compra en el periodo actual, estuvo ausente en el anterior y tiene al menos una compra confirmada observada antes del periodo anterior. Un comprador recurrente compra en ambos. La primera compra observada indica el primer registro dentro del histórico de Gold y del filtro aplicado.

Especifica las fechas, la población y los filtros cuando compares cambios. Contrasta los compradores ausentes con su historial y ciclo habitual antes de decidir acciones de seguimiento.

## Saldo de inventario y conteo

El saldo por producto parte del último conteo y agrega compras confirmadas y resta ventas confirmadas posteriores. Si se carece de conteo se usan los movimientos confirmados disponibles. Un saldo negativo indica un faltante y un saldo en cero indica igualdad del cálculo. La aplicación muestra un estado sin datos cuando faltan conteo y movimientos.

En Inventario, revisa el corte y la unidad registrada antes de comparar dos saldos. Para conciliar un faltante con el inventario físico, contrasta las compras, las ventas y el último conteo disponible para el producto.

## Variables de recompra a 30 días

El bosque de recompra estima la probabilidad de una compra confirmada en los próximos 30 días desde el corte. Usa recencia, número de fechas con compra en 30, 90 y 180 días, mediana y promedio de intervalos recientes, último intervalo y tiempo entre la primera y la última compra observada.

Se necesitan compras confirmadas en al menos tres fechas distintas para construir las variables. Usa el corte y la fecha de generación guardados, y revisa la cobertura de clientes evaluados antes de extrapolar una proporción de recompra.

## Variables de riesgo de inactividad comercial

La regresión logística estima la probabilidad de alcanzar dos ciclos habituales sin una compra confirmada. El ciclo es la mediana de hasta cinco intervalos recientes entre fechas distintas de compra. El horizonte es el tiempo hasta el umbral individual calculado. Si el cliente ya llegó al umbral, la situación es observada.

Las variables incluyen días desde la última compra, ciclo típico, ciclos transcurridos, días restantes al umbral, dispersión de intervalos, fechas de compra en hasta 90 días y cantidad de intervalos recientes. Una probabilidad describe una estimación en el corte y el estado administrativo se conserva por separado.

## Variables y horizonte del pronóstico de ventas

El pronóstico guardado estima unidades semanales de venta por producto en las cuatro semanas siguientes. Las referencias usan promedios de 12 y 4 semanas completas. El modelo de árboles usa cantidades semanales recientes, promedios, frecuencia de semanas con ventas y calendario de la semana prevista.

La evaluación compara el pronóstico con unidades efectivamente vendidas después del cierre de la semana prevista. Compara productos con su propia unidad de catálogo. Para interpretar un pronóstico revisa la fecha de corte, su versión y la cobertura del producto.

## Consultar y conciliar un informe

Abre Análisis y luego Informes. Elige un rango Desde–Hasta en DD/MM/AAAA y la moneda que corresponde al análisis. Las fechas son inclusivas. Ver informe desde el Panel general lleva el rango a la vista detallada. Imprimir informe abre el diálogo del navegador.

Para conciliar con el asistente, usa las mismas fechas, estado de operación y métrica. En Gold, los importes analíticos en COP se calculan con la tasa guardada. La moneda original como filtro selecciona operaciones de esa moneda.

## Revisar una sugerencia comercial

Abre Análisis y luego Pedidos sugeridos o Seguimiento comercial, según el acceso y el caso. Revisa el historial, las fechas observadas y la disponibilidad del producto. La sugerencia usa recurrencia documentada y requiere confirmación humana. El registro en la plataforma externa se realiza mediante el procedimiento autorizado por la empresa.

## Validar el Excel consolidado

Administración abre Importar Excel, carga el archivo y selecciona la hoja. Revisa el destino y la correspondencia de columnas. Cuando la hoja contiene operaciones, verifica que los clientes y productos de referencia ya estén cargados.

Usa Validar y previsualizar para identificar filas nuevas, actualizadas, sin cambios o rechazadas. Corrige los errores antes de confirmar la importación. Para autorizar cambios en registros existentes, selecciona Actualizar registros con la misma clave.

## Revisar el monitoreo de modelos

Administración abre Análisis y luego Monitoreo de modelos. Revisa la versión, la evaluación histórica, la cobertura y los cambios en las variables. Una señal de vigilancia es un motivo para estudiar su origen con datos representativos. Antes de entrenar identifica el modelo y el corte que se van a evaluar.

El Brier observado usa predicciones cuyo horizonte ya cerró y compara la probabilidad con el resultado observado. El MAE de pronósticos de ventas mide el error absoluto medio en unidades. La calidad del piloto se comprueba con datos sintéticos y la evaluación operativa requiere datos empresariales autorizados.

Las reglas de origen están en [Reglas y aceptación](REGLAS_Y_ACEPTACION.md) y en [la guía del proyecto](../README.md). Las variables de predicción proceden de [las funciones de clientes](../src/python/customer_features.py) y [el pronóstico de ventas](../src/python/forecast.py).
## Medir la concentración comercial

La participación individual divide el importe confirmado de cada grupo por el total confirmado del periodo y los filtros. La participación acumulada suma las cuotas en orden de mayor a menor importe. Un grupo principal con al menos 20 % o cinco grupos con al menos 50 % acumulado activan el criterio exploratorio del asistente. Estos límites sirven para orientar la investigación y requieren validación comercial antes de adoptarse como política.

## Descomponer la variación de ingresos

La facturación es el producto de compradores distintos, registros confirmados por comprador e importe medio por registro confirmado. La descomposición de Shapley promedia los aportes de estos factores sobre los seis órdenes de sustitución. Los aportes concilian con la variación total. Una contribución contable describe de dónde viene la diferencia numérica. Establecer su causa empresarial requiere evidencia adicional.

## Conciliar compras ventas y saldos

La apertura corresponde al cierre del día anterior. Los movimientos de compras y ventas confirmadas se agregan por producto y periodo antes de cruzarlos. El saldo calculado considera el último conteo registrado y los movimientos posteriores. Un saldo negativo señala faltante en los registros. Confirmar existencias físicas requiere un conteo y explicar un incumplimiento de pedido requiere información de pedidos, compromisos y entregas.

## Priorizar contactos con recompra

La priorización cruza el catálogo activo, el historial confirmado y las probabilidades de recompra aplicables al corte y versión solicitados. La recencia mide días desde la última compra confirmada. El ciclo habitual usa la mediana de hasta cinco intervalos entre compras. Un umbral de 70 % de probabilidad y dos ciclos de recencia son criterios exploratorios. La estimación informa la prioridad de contacto y su cobertura depende de los clientes con predicción compatible.
