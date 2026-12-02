# Deltawash — Sistema de Fila Virtual y Estimación de Espera

Aplicación web full-stack en tiempo real para la gestión de filas virtuales de un lavadero de autos de alta demanda espontánea (*walk-in*).

**Demo en vivo:** [https://app-deltawash.vercel.app/](https://app-deltawash.vercel.app/)

---

## Problema que resuelve

En lavaderos de alta rotación sin turno previo, los vehículos generan embotellamientos en la vereda y los clientes no saben cuánto tiempo real deberán esperar.

**Deltawash** desacopla la espera física del seguimiento del lavado:
1. **Pre-llegada (`/`):** El cliente consulta un semáforo público en tiempo real antes de salir de su casa.
2. **Check-in en el local (`/checkin`):** Al llegar, escanea un QR, carga su patente (y opcionalmente su WhatsApp) y entrega la llave en caja.
3. **Seguimiento en vivo (`/tracker/[id]`):** Monitorea su posición FIFO, la espera estimada y el cambio de estado desde una cafetería cercana, con recuperación automática de sesión (`localStorage`) y alerta por vibración al finalizar.
4. **Operación en caja (`/admin`):** El cajero gestiona los vehículos desde un tablero Kanban de 4 columnas protegido con Firebase Auth, sin exigir que los operarios de pista interactúen con pantallas.

---

## Stack Tecnológico

* **Frontend:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS, Lucide React
* **Backend / BaaS:** Firebase Firestore (suscripciones en tiempo real con `onSnapshot` y transacciones atómicas con `writeBatch`) y Firebase Authentication
* **Deploy:** Vercel
* **Testing:** Node.js built-in test runner (`node:test` + `node:assert/strict`)

---

## Arquitectura de Rutas

| Ruta | Perfil | Enfoque | Funcionalidad principal |
| :--- | :--- | :--- | :--- |
| `/` | Cliente (pre-llegada) | Mobile-first | Semáforo público en tiempo real (espera estimada vs. tiempo total, puestos activos y cola). Si el cajero apaga el semáforo, muestra solo `"Abierto - Acercate a nuestro local"`. |
| `/checkin` | Cliente (en el local) | Mobile-first | Formulario minimalista tras escanear el QR físico. Normaliza la patente a mayúsculas, crea el turno en `pendiente_llave` y redirige al tracker. |
| `/tracker/[id]` | Cliente (esperando) | Mobile-first | Pantalla reactiva por estado (`Amarillo` en fila, `Azul` en lavado, `Verde Flúor` listo con vibración). Muestra posición FIFO, tiempo de espera, tiempo total y cupón promocional de cafetería. |
| `/admin` | Cajero / Admin | Desktop-first | Login con Firebase Auth + Tablero Kanban de 4 columnas, promoción automática FIFO al finalizar/cancelar, toggle de semáforo público y configuración en vivo de capacidad y promedio de lavado. |

---

## Modelo de Estimación de Espera

En lugar de multiplicar linealmente la cantidad total de autos por un tiempo fijo (lo cual no refleja un lavadero con varios puestos), el motor centralizado en [`src/lib/estimacionEspera.ts`](src/lib/estimacionEspera.ts) implementa un **modelo de capacidad simultánea con liberación progresiva**:

* **Capacidad simultánea configurable:** `4` vehículos por defecto.
* **Tiempo promedio de lavado configurable:** `35` minutos por defecto.
* **Intervalo promedio de liberación:**

$$\text{intervaloLiberacion} = \frac{\text{tiempoPromedioLavado}}{\text{capacidad}} = \frac{35}{4} = 8{,}75\text{ min}$$

### Reglas del cálculo
1. **Exclusión de estados inactivos:** Solo participan vehículos en `"lavado"` y `"espera"`. Los vehículos en `"pendiente_llave"`, `"listo"` y `"cancelado"` no consumen capacidad ni suman demora.
2. **Normalización FIFO:** Si existen puestos de lavado disponibles y vehículos esperando, la cola se normaliza en estricto orden *First In, First Out* (`creadoEn`).
3. **Caso A (hay capacidad disponible):** Si `autosEnLavado < capacidad` y `autosEnCola === 0`, la espera para iniciar es `0 min` y el tiempo total estimado es `35 min`.
4. **Caso B (capacidad completa):** Para un nuevo vehículo con `autosEnCola` esperando antes:
   * `esperaMinutos = (autosEnCola + 1) * intervaloLiberacion`
   * `totalMinutos = esperaMinutos + tiempoPromedioLavado`

| Vehículos en lavado | Vehículos en espera antes | Espera estimada (inicio) | Tiempo total estimado (retiro) |
| :---: | :---: | :---: | :---: |
| 0 a 3 | 0 | `0 min` | `35 min` |
| 4 | 0 | `8,75 min` | `43,75 min` |
| 4 | 1 | `17,5 min` | `52,5 min` |
| 4 | 2 | `26,25 min` | `61,25 min` |
| 4 | 3 | `35 min` | `70 min` |

Cuando un vehículo finaliza (`listo`) o se cancela (`cancelado`) en pista, la operación atómica con `writeBatch` promueve automáticamente al primer vehículo de la cola FIFO a `"lavado"` y todos los trackers conectados recalculan sus tiempos al instante vía `onSnapshot`.

---

## Estructura del Proyecto

```text
src/
├── app/
│   ├── page.tsx                  # Ruta / (Semáforo Público)
│   ├── checkin/page.tsx          # Ruta /checkin (QR Landing)
│   ├── tracker/[id]/page.tsx     # Ruta /tracker/[id] (Tracker en vivo)
│   └── admin/page.tsx            # Ruta /admin (Kanban + Auth + Parámetros)
├── components/
│   ├── kanban/                   # KanbanColumn y KanbanCard
│   └── ui/                       # Button, Input, ToggleSwitch, TurnoActivoBanner
├── lib/
│   ├── estimacionEspera.ts       # Motor puro de cálculo de espera y cola FIFO
│   ├── firebase.ts               # Inicialización Singleton de Firebase
│   └── turnoStorage.ts           # Persistencia de turno activo en localStorage
├── services/
│   └── lavaderoService.ts        # Listeners onSnapshot y mutaciones atómicas (writeBatch)
└── types/
    └── lavadero.ts               # Tipos de dominio (TurnoActivo, ConfiguracionGlobal, etc.)
tests/
└── estimacionEspera.test.mjs     # Pruebas unitarias del modelo de espera (node:test)
firestore.rules                   # Reglas de seguridad de Firestore
```

---

## Estructura de Firestore y Seguridad

* `turnos_activos/{id}`: Vehículos actualmente en el flujo (`patente`, `telefono?`, `estado`, `creadoEn`, `iniciadoLavadoEn?`).
* `historial_lavados/{id}`: Registro histórico de lavados entregados o cancelados (`+ finalizadoEn`).
* `configuracion/global`: Parámetros globales (`semaforo_publico_activo`, `minutos_promedio_por_auto`, `capacidad_simultanea`).

Las reglas de acceso propuestas en [`firestore.rules`](firestore.rules) permiten lectura pública del estado de la fila y creación pública únicamente de documentos en estado inicial `pendiente_llave`, restringiendo las transiciones de estado, cancelaciones, entregas y cambios de configuración a usuarios autenticados en Firebase Auth.

---

## Instalación y Ejecución Local

1. **Clonar el repositorio e instalar dependencias:**
   ```bash
   git clone https://github.com/MateoMigone/app-deltawash.git
   cd app-deltawash
   npm install
   ```

2. **Configurar variables de entorno:**
   Copiar `.env.local.example` a `.env.local` y completar con las credenciales de un proyecto de Firebase (con **Firestore Database** y **Authentication → Email/Password** habilitados):
   ```bash
   cp .env.local.example .env.local
   ```

3. **Levantar el servidor de desarrollo:**
   ```bash
   npm run dev
   ```

4. **Ejecutar tests unitarios y chequeo de tipos:**
   ```bash
   npm test
   npm run typecheck
   ```
