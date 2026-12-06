# Puesta en producción de la Página de Pago AZUL — VENDO BOTE RD

AZUL entregó las credenciales de **producción** (URL `https://pagos.azul.com.do/PaymentPage/Default.aspx`, un
`MerchantID` y una llave privada). Esta guía es el paso a paso para activarlas sin riesgo. **La llave privada no
va en este documento, ni en GitHub, ni en ningún chat o correo: solo en Railway.**

## Lo que ya está listo en el sitio (verificado)
- Firma `AuthHash` HMAC-SHA512 y verificación de la respuesta (probadas contra el ambiente de pruebas de AZUL: pago
  aprobado `IsoCode 00` y declinado).
- Monto calculado por el servidor, ITBIS 18 % desglosado, aviso de moneda RD$/DOP en el checkout.
- Recibo por correo y comprobante en pantalla (con conversión DCC si aplica). Nunca se guardan datos de tarjeta.
- Páginas legales, logos y política de entrega. Retención de turno de 15 minutos y conciliación de cobros por revisar.
- **Lanzamiento gradual:** mientras exista `AZUL_TEST_EMAILS`, solo esos correos ven la opción de tarjeta.

## Paso 1 — Cargar las variables en Railway (lo haces tú, 2 minutos)
Railway → proyecto `vendobote-rd` → servicio `vendo-bote-rd` → pestaña **Variables**. Guarda las tres juntas:

| Variable | Valor |
|---|---|
| `AZUL_MERCHANT_ID` | el `Merchant ID` del correo de AZUL (producción) |
| `AZUL_AUTH_KEY` | la «Llave Privada» del correo de AZUL (producción), sin espacios ni comillas |
| `AZUL_ENV` | `prod` |

Ya están cargadas: `AZUL_MERCHANT_NAME=VENDO BOTE RD`, `BUSINESS_ADDRESS`, `AZUL_ITBIS_RATE=0.18` y
`AZUL_TEST_EMAILS` (tus dos cuentas de prueba, que **dejas puesta** para el primer cobro real).
No deben existir `AZUL_ALLOW_TEST_IN_PROD` ni `AZUL_PAYMENT_URL`.

Al guardar, Railway redespliega solo. Avísame y verifico en los registros que las credenciales quedaron bien
(el servidor registra su longitud: 11 caracteres el MerchantID y 128 la llave) y que la URL es la de producción.

## Paso 2 — Primera transacción real (la haces tú, con tu tarjeta)
AZUL pide una transacción de prueba **en producción**: es un cobro real.
1. Entra con una de las dos cuentas de prueba, elige la embarcación y el turno más barato, y paga con **Tarjeta (AZUL)**.
2. Completa el pago con tu tarjeta (y 3D Secure si tu banco lo pide).
3. Debes llegar a «¡Pago aprobado!» con el comprobante, y recibir el correo de recibo.
4. Avísame: verifico en los registros del servidor y en la base que quedó `approved`, con autorización y RRN.

## Paso 3 — Devolver ese cobro
Es una prueba: anula o devuelve el cobro desde el **portal de AZUL** (www.azul.com.do → tus transacciones),
con el RRN del recibo. Después, en el panel de administración, borra la reserva de prueba para liberar el turno.

## Paso 4 — Abrir la tarjeta a todos los clientes
Borra la variable `AZUL_TEST_EMAILS` en Railway. Desde ese momento todos ven «Tarjeta (AZUL)».

## Si algo falla
- **Pantalla de AZUL «Tu requerimiento no pudo ser completado»:** casi siempre es una de las dos claves mal copiada.
  Mira el registro `AZUL credenciales →` y compara las longitudes (11 y 128).
- **«Monto excede el límite del comercio» (`SGS-005005`):** pide a AZUL subir el límite por transacción.
- **Cobro aprobado sin reserva confirmada:** aparece en el panel como «pagos con tarjeta por revisar» y llega un
  correo de aviso; concíliala con el portal de AZUL (devolver o confirmar a mano).
- Contacto AZUL: Soluciones Integradas, 809-544-3659, solucionesintegradas@AZUL.com.do.

## Seguridad de las credenciales
- Trata la llave como una contraseña (lo pide AZUL). Si se compartió en un chat o correo, pídele a AZUL que la rote.
- Activa la verificación en 2 pasos en Railway, GitHub y el correo.
