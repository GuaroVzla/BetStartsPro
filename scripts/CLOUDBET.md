# Apuestas múltiples en Cloudbet

La **API pública** de Cloudbet (`/pub/v3/bets/place`) solo acepta apuestas
**simples**: su esquema es `eventId + marketUrl + price + side` y no existe un
campo de piernas. Las combinadas viven únicamente en la web, así que se
automatizan con Playwright y una sesión exportada (mismo patrón que Apuestas
Royal).

## 1. Exportar la sesión

1. Abre Chrome con depuración remota:
   `chrome --remote-debugging-port=9222`
2. Inicia sesión en https://www.cloudbet.com/ en esa ventana.
3. Ejecuta:

```bash
npm run cloudbet:export
# equivale a: node scripts/cloudbet-export-session.mjs
# otra URL CDP: CLOUDBET_CDP_URL=http://127.0.0.1:9333 npm run cloudbet:export
```

Se escribe `.cloudbet-storage-state.json` (gitignored). **Es tu sesión
iniciada**: no lo compartas ni lo subas al repositorio.

## 2. Preparar las piernas

Crea un JSON con el monto y las selecciones (ver
`scripts/cloudbet-legs.example.json`):

```json
{
  "stake": 10,
  "legs": [
    { "url": "https://www.cloudbet.com/es/sports/...", "selection": "Real Madrid", "odds": 2.1 },
    { "url": "https://www.cloudbet.com/es/sports/...", "selection": "Empate", "odds": 3.4 }
  ]
}
```

- `url`: página del mercado (la del evento o la del deporte).
- `selection`: texto exacto que aparece en el botón de la cuota (equipo,
  `Empate`, `Over 2.5`…).
- `odds`: cuota que esperas. Sirve de verificación de seguridad.

## 3. Simular (por defecto)

```bash
npm run cloudbet:parlay -- --legs legs.json
```

Añade cada pierna al boletín, lee la cuota combinada, guarda un screenshot
(`.cloudbet-parlay-*.png`) y **no apuesta**.

## 4. Apostar de verdad

```bash
npm run cloudbet:parlay -- --legs legs.json --place
```

Antes de enviar verifica:

- que leyó una cuota combinada del boletín, y
- que no difiere más del 10% del producto de las cuotas indicadas
  (`--max-odds-drift 0.05` para un margen más estricto).

Si no coincide, aborta sin apostar.

## Opciones

| Opción | Descripción |
| --- | --- |
| `--legs <archivo>` | JSON con las piernas (obligatorio) |
| `--stake <monto>` | Sobrescribe el monto del JSON |
| `--place` | Envía la apuesta (sin esta opción solo simula) |
| `--headless` | Sin ventana de navegador (la web puede detectarlo) |
| `--max-odds-drift <0-1>` | Margen máximo de cuota (default 0.1) |

## Limitaciones y solución de problemas

- Los selectores del boletín son heurísticos: si Cloudbet cambia el DOM hay que
  ajustarlos (`addLeg` / `readSlip` en `scripts/cloudbet-place-parlay.mjs`).
- Si el login se cae, vuelve a exportar la sesión.
- Cloudflare puede bloquear el navegador headless: usa `--headed` (default) con
  una ventana real.
- Nunca dejes `--place` en un job automático sin revisar el screenshot.
- Si Playwright no tiene navegador instalado: `npx playwright install chromium`.
