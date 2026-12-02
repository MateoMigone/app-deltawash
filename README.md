# Deltawash — Virtual Queue & Real-Time Wait Estimation System

A real-time full-stack web application for managing virtual queues at a high-demand walk-in car wash.

**Live Demo:** [https://app-deltawash.vercel.app/](https://app-deltawash.vercel.app/)

---

## Problem Statement

High-turnover walk-in car washes often suffer from physical street congestion and poor visibility into actual wait times.

**Deltawash** decouples physical waiting from service tracking:
1. **Pre-arrival (`/`):** Customers check a real-time public traffic-light indicator before leaving home.
2. **On-site Check-in (`/checkin`):** Upon arrival, customers scan a QR code, submit their license plate (and optional WhatsApp number), and hand their keys to the cashier.
3. **Live Tracker (`/tracker/[id]`):** Customers monitor their FIFO queue position, estimated wait time, and real-time wash status from a nearby café, complete with `localStorage` session recovery and vibration alerts when ready.
4. **Cashier Operations (`/admin`):** The cashier manages vehicles through a 4-column Kanban board protected by Firebase Auth—without requiring wash bay operators to interact with screens.

---

## Tech Stack

* **Frontend:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS, Lucide React
* **Backend / BaaS:** Firebase Firestore (real-time `onSnapshot` subscriptions and atomic `writeBatch` mutations) & Firebase Authentication
* **Deployment:** Vercel
* **Testing & CI:** Vitest, React Testing Library, jsdom, GitHub Actions CI

---

## Route Architecture

| Route | User Role | Design Focus | Core Functionality |
| :--- | :--- | :--- | :--- |
| `/` | Customer (pre-arrival) | Mobile-first | Real-time public status indicator showing estimated start wait vs. total wash time, active bays, and queue count. When toggled off by the admin, displays `"Abierto - Acercate a nuestro local"`. |
| `/checkin` | Customer (on-site) | Mobile-first | Minimalist QR landing form. Auto-uppercases license plates, creates a `pendiente_llave` ticket in Firestore, and redirects to the live tracker. |
| `/tracker/[id]` | Customer (waiting) | Mobile-first | Reactive full-screen status view (`Yellow` queued, `Blue` washing, `Neon Green` ready with vibration). Displays FIFO position, wait vs. total time, and a café cross-promotion card. |
| `/admin` | Cashier / Admin | Desktop-first | Firebase Auth login + 4-column Kanban board, automatic FIFO queue promotion on completion/cancellation, public traffic-light toggle, and live controls for bay capacity and average wash duration. |

---

## Wait-Time Estimation Model

Instead of multiplying total vehicles by a flat per-car duration (which misrepresents multi-bay car washes), the centralized engine in [`src/lib/waitEstimation.ts`](src/lib/waitEstimation.ts) implements a **concurrent capacity & progressive release model**:

* **Default concurrent bay capacity:** `4` vehicles (configurable)
* **Default average wash time:** `35` minutes (configurable)
* **Average bay release interval:**

$$\text{releaseInterval} = \frac{\text{averageWashTime}}{\text{capacity}} = \frac{35}{4} = 8.75\text{ min}$$

### Estimation Rules
1. **Inactive state exclusion:** Only vehicles in `"lavado"` (washing) and `"espera"` (waiting) contribute to workload. Vehicles in `"pendiente_llave"` (key pending), `"listo"` (ready), and `"cancelado"` (cancelled) are excluded.
2. **FIFO normalization:** If wash bays are free while vehicles are waiting, the queue is automatically normalized in strict *First In, First Out* order (`creadoEn`).
3. **Case A (capacity available):** If `autosEnLavado < capacity` and `autosEnCola === 0`, wait time to start is `0 min` and total estimated time is `35 min`.
4. **Case B (all bays occupied):** For a new arrival with `autosEnCola` vehicles waiting ahead:
   * `esperaMinutos = (autosEnCola + 1) * releaseInterval`
   * `totalMinutos = esperaMinutos + averageWashTime`

| Vehicles Washing | Vehicles Waiting Ahead | Estimated Start Wait | Estimated Total Time (Pickup) |
| :---: | :---: | :---: | :---: |
| 0 to 3 | 0 | `0 min` | `35 min` |
| 4 | 0 | `8.75 min` | `43.75 min` |
| 4 | 1 | `17.5 min` | `52.5 min` |
| 4 | 2 | `26.25 min` | `61.25 min` |
| 4 | 3 | `35 min` | `70 min` |

Whenever a vehicle finishes (`listo`) or is cancelled (`cancelado`) while in a bay, an atomic `writeBatch` automatically promotes the first queued vehicle (FIFO) to `"lavado"`, and all connected trackers recalculate immediately via `onSnapshot`.

---

## Project Structure

```text
src/
├── app/
│   ├── page.tsx                  # Route / (Public Status Indicator)
│   ├── checkin/page.tsx          # Route /checkin (QR Landing)
│   ├── tracker/[id]/page.tsx     # Route /tracker/[id] (Live Tracker)
│   └── admin/page.tsx            # Route /admin (Kanban + Auth + Parameters)
├── components/
│   ├── kanban/                   # KanbanColumn & KanbanCard
│   └── ui/                       # Button, Input, ToggleSwitch, ActiveTicketBanner
├── lib/
│   ├── waitEstimation.ts         # Pure wait-time estimation & FIFO queue engine
│   ├── firebase.ts               # Firebase Singleton initialization
│   └── ticketStorage.ts          # Active ticket persistence in localStorage
├── services/
│   └── carWashService.ts         # Firestore onSnapshot listeners & atomic writeBatch mutations
└── types/
    └── carWash.ts                # Domain types (TurnoActivo, ConfiguracionGlobal, etc.)
tests/
├── setup.ts                      # Vitest & jest-dom test setup
├── waitEstimation.test.ts        # Unit tests for the wait estimation engine
└── components/
    ├── KanbanCard.test.tsx       # Component tests for Kanban cards & transitions
    └── ToggleSwitch.test.tsx     # Component tests for the admin toggle switch
.github/
└── workflows/
    └── ci.yml                    # GitHub Actions CI (typecheck + Vitest on push/PR)
firestore.rules                   # Firestore security rules
```

---

## Firestore Schema & Security Rules

* `turnos_activos/{id}`: Active vehicles in the workflow (`patente`, `telefono?`, `estado`, `creadoEn`, `iniciadoLavadoEn?`).
* `historial_lavados/{id}`: Completed or cancelled wash records (`+ finalizadoEn`).
* `configuracion/global`: Global settings (`semaforo_publico_activo`, `minutos_promedio_por_auto`, `capacidad_simultanea`).

The security rules in [`firestore.rules`](firestore.rules) allow public read access to active queue status and public creation exclusively in the initial `pendiente_llave` state, while restricting state transitions, cancellations, deliveries, and configuration updates to authenticated Firebase Auth users.

---

## Local Setup & Development

1. **Clone the repository and install dependencies:**
   ```bash
   git clone https://github.com/MateoMigone/app-deltawash.git
   cd app-deltawash
   npm install
   ```

2. **Configure environment variables:**
   Copy `.env.local.example` to `.env.local` and fill in your Firebase project credentials (with **Firestore Database** and **Authentication → Email/Password** enabled):
   ```bash
   cp .env.local.example .env.local
   ```

3. **Start the development server:**
   ```bash
   npm run dev
   ```

4. **Run unit tests and type checking:**
   ```bash
   npm test
   npm run typecheck
   ```
