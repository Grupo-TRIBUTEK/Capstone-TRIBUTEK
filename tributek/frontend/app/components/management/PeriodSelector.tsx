"use client"

import { useEffect, useId, useRef, useState } from "react"
import { validPeriod } from "../ficha/model"
import Icon from "../ui/Icon"

const months = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"]

/** Conserva el botón de gestión y permite elegir mes y año sin un campo nativo oculto. */
export default function PeriodSelector({ label, value, onChange }: {
  label: string
  value: string
  onChange: (period: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(value.slice(5, 7))
  const [year, setYear] = useState(value.slice(0, 4))
  const container = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const monthInput = useRef<HTMLSelectElement>(null)
  const dialogId = useId()

  useEffect(() => {
    if (!open) return
    monthInput.current?.focus()
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return
      event.preventDefault()
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener("pointerdown", outside)
    document.addEventListener("keydown", escape)
    return () => {
      document.removeEventListener("pointerdown", outside)
      document.removeEventListener("keydown", escape)
    }
  }, [open])

  function close() {
    setOpen(false)
    button.current?.focus()
  }

  return <div className="tk-field">
    <span>{label}</span>
    <div ref={container} style={{ position: "relative" }}>
      <button ref={button} type="button" className="tk-period-btn" aria-label={`${label}: ${value}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? dialogId : undefined} onClick={() => {
        if (open) {
          close()
          return
        }
        setMonth(value.slice(5, 7))
        setYear(value.slice(0, 4))
        setOpen(true)
      }}>
        {value || "Seleccionar período"} <Icon name="calendar" className="h-4 w-4" />
      </button>
      {open && <div id={dialogId} role="dialog" aria-label="Seleccionar período" style={{ position: "absolute", top: "calc(100% + 8px)", left: 0, zIndex: 40, width: 280, maxWidth: "calc(100vw - 48px)", padding: 16, background: "var(--surface, #fff)", border: "1px solid var(--border, #dbe2ec)", borderRadius: "var(--radius-sm, 8px)", boxShadow: "0 8px 24px #0002" }}>
        <form className="tk-stack" onSubmit={(event) => {
          event.preventDefault()
          const period = `${year}-${month}`
          if (!validPeriod(period)) return
          onChange(period)
          close()
        }}>
          <label className="tk-field"><span>Mes</span>
            <select ref={monthInput} aria-label="Mes" value={month} onChange={(event) => setMonth(event.target.value)} required>
              {months.map((name, index) => <option key={name} value={String(index + 1).padStart(2, "0")}>{name}</option>)}
            </select>
          </label>
          <label className="tk-field"><span>Año</span>
            <input aria-label="Año" type="number" min="2000" max="2100" step="1" value={year} onChange={(event) => setYear(event.target.value)} required />
          </label>
          <div className="tk-actions">
            <button type="button" onClick={close}>Cancelar</button>
            <button className="primary" type="submit">Aplicar</button>
          </div>
        </form>
      </div>}
    </div>
  </div>
}
