'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { db } from '../../lib/firebase';
import { collection, getDocs, doc, updateDoc } from 'firebase/firestore';
import { 
  guardarSesion, 
  obtenerSesiones, 
  cobrarSesion, 
  eliminarSesion,
  obtenerPacientes, 
  obtenerProfesionales,
  obtenerGastos,
  liquidarSesionesProfesional 
} from '../../lib/servicios';
import { Sesion, Paciente, Gasto, CuentaDestino, MetodoPago, Modalidad, Profesional } from '../../types';
import { 
  CreditCard, 
  CheckCircle2, 
  Search, 
  Calendar, 
  Clock, 
  Building, 
  Wallet, 
  Banknote, 
  Landmark,
  ChevronDown, 
  ChevronUp, 
  ChevronsDownUp, 
  ChevronsUpDown,
  CalendarDays,
  Check,
  AlertCircle,
  BadgeCheck,
  Receipt,
  X,
  UserCheck,
  Trash2,
  DoorOpen,
  User,
  Upload,
  Paperclip,
  ArrowDownToLine
} from 'lucide-react';

const CATEGORIAS_INGRESO_DEFAULT = [
  'Reintegro de Caja',
  'Aporte Dirección / Sandra',
  'Reposición Fondo Fijo',
  'Ajuste de Caja',
  'Otro Ingreso'
];

const extraerHoraDeTexto = (texto?: string): string => {
  if (!texto) return '';
  const match = texto.match(/(\d{1,2}:\d{2})/);
  return match ? match[1].padStart(5, '0') : '';
};

// Comprime imágenes a JPEG ligero para guardarlas directo en Firestore sin superar el límite de 1MB
const procesarComprobanteArchivo = (file: File): Promise<{ dataUrl: string; nombre: string; tipo: string }> => {
  return new Promise((resolve, reject) => {
    if (file.type === 'application/pdf') {
      if (file.size > 650 * 1024) {
        reject(new Error('El PDF supera los 650 KB. Sacale una captura/foto y subila como imagen para comprimirla automáticamente.'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve({ dataUrl: String(reader.result), nombre: file.name, tipo: 'application/pdf' });
      reader.onerror = () => reject(new Error('No se pudo leer el archivo PDF.'));
      reader.readAsDataURL(file);
      return;
    }

    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const MAX_WIDTH = 1100;
          let { width, height } = img;
          if (width > MAX_WIDTH) {
            height = Math.round((height * MAX_WIDTH) / width);
            width = MAX_WIDTH;
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('No se pudo procesar la imagen.'));
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
          resolve({ dataUrl, nombre: file.name, tipo: 'image/jpeg' });
        };
        img.onerror = () => reject(new Error('La imagen no es válida.'));
        img.src = String(e.target?.result || '');
      };
      reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
      reader.readAsDataURL(file);
      return;
    }

    reject(new Error('Formato no soportado. Subí una imagen (JPG/PNG) o un PDF liviano.'));
  });
};

export default function CajaModulo() {
  const { user } = useAuth();

  const [sesiones, setSesiones] = useState<Sesion[]>([]);
  const [gastos, setGastos] = useState<Gasto[]>([]);
  const [pacientes, setPacientes] = useState<Paciente[]>([]);
  const [profesionales, setProfesionales] = useState<Profesional[]>([]);
  const [recepcionistas, setRecepcionistas] = useState<{ nombre: string; email: string }[]>([]);
  const [busqueda, setBusqueda] = useState('');
  const [filtroProfesional, setFiltroProfesional] = useState('TODOS');
  const [filtroEstado, setFiltroEstado] = useState<'Todos' | 'Pendiente' | 'Cobrado' | 'AtendidasSinCobrar'>('Todos');
  const [cargando, setCargando] = useState(false);
  const [guardadoExito, setGuardadoExito] = useState(false);

  const [mostrarAgendaRef, setMostrarAgendaRef] = useState(false);
  const [tarjetasColapsadas, setTarjetasColapsadas] = useState<{ [id: string]: boolean }>({});
  const [todasColapsadas, setTodasColapsadas] = useState(false);

  // Cobro manual de sesión pendiente (permite editar/cargar monto sobre la misma sesión)
  const [cobrandoSesionId, setCobrandoSesionId] = useState<string | null>(null);
  const [montoCobro, setMontoCobro] = useState('');
  const [cuentaCobro, setCuentaCobro] = useState<CuentaDestino>('Santander');
  const [metodoCobro, setMetodoCobro] = useState<MetodoPago>('Transferencia');
  const [comprobanteCobro, setComprobanteCobro] = useState('');
  const [procesandoCobro, setProcesandoCobro] = useState(false);

  // Modal de Liquidación (en el momento o cierre de viernes)
  const [modalLiquidacionAbierto, setModalLiquidacionAbierto] = useState(false);
  const [profesionalALiquidar, setProfesionalALiquidar] = useState<{ id: string; nombre: string } | null>(null);
  const [sesionesSeleccionadasLiquidacion, setSesionesSeleccionadasLiquidacion] = useState<string[]>([]);
  const [cuentaLiquidacionSalida, setCuentaLiquidacionSalida] = useState<CuentaDestino>('Santander');
  const [comprobanteLiquidacion, setComprobanteLiquidacion] = useState('');
  const [comprobanteAdjunto, setComprobanteAdjunto] = useState<{ dataUrl: string; nombre: string; tipo: string } | null>(null);
  const [errorAdjunto, setErrorAdjunto] = useState('');
  const [procesandoLiquidacion, setProcesandoLiquidacion] = useState(false);
  const [liquidacionExito, setLiquidacionExito] = useState(false);

  // Buscador predictivo de pacientes
  const [textoBusquedaPaciente, setTextoBusquedaPaciente] = useState('');
  const [dropdownPacienteAbierto, setDropdownPacienteAbierto] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const mesActualKey = useMemo(() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  }, []);

  const [mesSeleccionado, setMesSeleccionado] = useState<string>(mesActualKey);

  // Tipo de ingreso: Sesión con Paciente vs Alquiler de Consultorio vs Ingreso / Reintegro Manual
  const [tipoRegistro, setTipoRegistro] = useState<'Sesion' | 'AlquilerConsultorio' | 'IngresoManual'>('Sesion');
  const [detalleAlquiler, setDetalleAlquiler] = useState('Alquiler de Consultorio (1 módulo)');

  // Campos para Ingreso / Reintegro Manual
  const [categoriaIngreso, setCategoriaIngreso] = useState('Reintegro de Caja');
  const [detalleIngresoManual, setDetalleIngresoManual] = useState('');

  // Formulario Asentar Sesión / Alquiler / Ingreso Manual
  const [pacienteSeleccionadoId, setPacienteSeleccionadoId] = useState('');
  const [profesionalId, setProfesionalId] = useState('');
  const [modalidad, setModalidad] = useState<Modalidad>('Presencial');
  const [fechaTurno, setFechaTurno] = useState(() => new Date().toISOString().slice(0, 10));
  const [horaTurno, setHoraTurno] = useState('16:00');
  const [importe, setImporte] = useState('18000');
  const [cobrarInmediato, setCobrarInmediato] = useState(false);
  const [cuentaInmediata, setCuentaInmediata] = useState<CuentaDestino>('Efectivo');
  const [comprobanteInmediato, setComprobanteInmediato] = useState('');

  // Detección automática del nombre real del operador activo (sin mostrar email)
  const operadorActual = useMemo(() => {
    const email = user?.email?.toLowerCase().trim() || '';
    const encontrado = recepcionistas.find(r => r.email === email && r.nombre.trim());
    if (encontrado) return encontrado.nombre.trim();
    if (user?.nombre && String(user.nombre).trim()) return String(user.nombre).trim();
    if (
      email === 'sandell661@gmail.com' ||
      email === 'admin@centrociap.com.ar' ||
      email.includes('sandra') ||
      email.includes('direccion')
    ) {
      return 'Lic. Sandra';
    }
    return 'Recepción CIAP';
  }, [user, recepcionistas]);

  const cargarDatos = async () => {
    try {
      const [dataSesiones, dataPacientes, dataProfesionales, dataGastos, snapRecep] = await Promise.all([
        obtenerSesiones(),
        obtenerPacientes(),
        obtenerProfesionales(),
        obtenerGastos(),
        getDocs(collection(db, 'recepcionistas'))
      ]);
      setSesiones(dataSesiones.sort((a, b) => (b.fechaIso || '').localeCompare(a.fechaIso || '')));
      setPacientes(dataPacientes);
      setProfesionales(dataProfesionales);
      setGastos(dataGastos);
      setRecepcionistas(
        snapRecep.docs.map(d => ({
          nombre: String(d.data().nombre || ''),
          email: String(d.data().email || '').toLowerCase().trim()
        }))
      );

      if (dataPacientes.length > 0 && !pacienteSeleccionadoId) {
        const p0 = dataPacientes[0] as any;
        setPacienteSeleccionadoId(p0.id);
        const profId = p0.profesionalId || (dataProfesionales[0]?.id ?? '');
        setProfesionalId(profId);
        setModalidad(p0.modalidad || 'Presencial');

        const horaInicial = p0.horaAtencion || extraerHoraDeTexto(p0.diasAtencion);
        if (horaInicial) setHoraTurno(horaInicial);
        if (p0.fechaAtencion) setFechaTurno(p0.fechaAtencion);
      } else if (dataProfesionales.length > 0 && !profesionalId) {
        setProfesionalId(dataProfesionales[0].id);
      }
    } catch (error) {
      console.error('Error cargando datos:', error);
    }
  };

  useEffect(() => {
    cargarDatos();
  }, []);

  useEffect(() => {
    const handleClickAfuera = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setDropdownPacienteAbierto(false);
      }
    };
    document.addEventListener('mousedown', handleClickAfuera);
    return () => document.removeEventListener('mousedown', handleClickAfuera);
  }, []);

  // Lista dinámica de categorías de Ingreso / Reintegro (predeterminadas + las guardadas en Firebase)
  const categoriasIngresoDisponibles = useMemo(() => {
    const setCats = new Set<string>(CATEGORIAS_INGRESO_DEFAULT);
    sesiones.forEach((s) => {
      if ((s as any).tipoServicio === 'IngresoManual' && s.pacienteNombre) {
        const parteCategoria = s.pacienteNombre.split(' · ')[0]?.trim();
        if (parteCategoria) setCats.add(parteCategoria);
      }
    });
    return Array.from(setCats);
  }, [sesiones]);

  const handleSeleccionarPaciente = (p: Paciente) => {
    const pData = p as any;
    setPacienteSeleccionadoId(p.id);
    const idProf = p.profesionalId || (profesionales[0]?.id ?? '');
    setProfesionalId(idProf);
    setModalidad(p.modalidad || 'Presencial');

    const horaReal = pData.horaAtencion || extraerHoraDeTexto(pData.diasAtencion);
    if (horaReal) setHoraTurno(horaReal);
    if (pData.fechaAtencion) setFechaTurno(pData.fechaAtencion);

    setTextoBusquedaPaciente('');
    setDropdownPacienteAbierto(false);
  };

  const pacienteSeleccionadoObj = useMemo(() => {
    return pacientes.find(p => p.id === pacienteSeleccionadoId) || null;
  }, [pacientes, pacienteSeleccionadoId]);

  const pacientesPrediccion = useMemo(() => {
    if (!textoBusquedaPaciente.trim()) return pacientes.slice(0, 10);
    const busq = textoBusquedaPaciente.toLowerCase().trim();
    return pacientes.filter(p => 
      `${p.nombre} ${p.apellido} ${p.dni} ${p.telefono}`.toLowerCase().includes(busq)
    ).slice(0, 10);
  }, [pacientes, textoBusquedaPaciente]);

  const mesesDisponibles = useMemo(() => {
    const setMeses = new Set<string>();
    setMeses.add(mesActualKey);
    sesiones.forEach(s => {
      if (s.fecha) setMeses.add(s.fecha.slice(0, 7));
    });
    return Array.from(setMeses).sort().reverse();
  }, [sesiones, mesActualKey]);

  const formatearNombreMes = (claveMes: string) => {
    const [anio, mes] = claveMes.split('-');
    const fecha = new Date(Number(anio), Number(mes) - 1, 1);
    const nombre = fecha.toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
    return nombre.charAt(0).toUpperCase() + nombre.slice(1);
  };

  const profesionalFiltroObj = useMemo(() => {
    if (filtroProfesional === 'TODOS') return null;
    return profesionales.find(p => p.id === filtroProfesional) || null;
  }, [profesionales, filtroProfesional]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importe || isNaN(Number(importe)) || Number(importe) <= 0) return;

    const esAlquiler = tipoRegistro === 'AlquilerConsultorio';
    const esIngresoManual = tipoRegistro === 'IngresoManual';

    if (esIngresoManual && !detalleIngresoManual.trim()) {
      alert('Ingresá el motivo o detalle de qué sucedió para que quede registrado.');
      return;
    }

    const pacienteObj = pacientes.find(p => p.id === pacienteSeleccionadoId);
    const profObj = profesionales.find(p => p.id === profesionalId) || profesionales[0];

    const nombreProf = esIngresoManual
      ? 'Caja General CIAP'
      : (profObj ? profObj.nombre : 'Profesional CIAP');

    const nombreConcepto = esIngresoManual
      ? `${categoriaIngreso.trim() || 'Ingreso Manual'} · ${detalleIngresoManual.trim()}`
      : esAlquiler
      ? `${detalleAlquiler.trim() || 'Alquiler de Consultorio'} · ${nombreProf}`
      : (pacienteObj ? `${pacienteObj.nombre} ${pacienteObj.apellido}` : 'Paciente General');

    setCargando(true);
    try {
      const entraCobrado = esIngresoManual ? true : cobrarInmediato;

      const nuevaSesion: any = {
        pacienteId: esIngresoManual
          ? 'ingreso-manual'
          : esAlquiler
          ? 'alquiler-consultorio'
          : (pacienteSeleccionadoId || 'sin-id'),
        pacienteNombre: nombreConcepto,
        profesionalId: esIngresoManual
          ? 'caja-ciap'
          : (profObj ? profObj.id : profesionalId),
        profesionalNombre: nombreProf,
        fecha: fechaTurno,
        hora: horaTurno,
        modalidad: (esAlquiler || esIngresoManual) ? 'Presencial' : modalidad,
        importe: Number(importe),
        estadoPago: entraCobrado ? 'Cobrado' : 'Pendiente',
        tipoServicio: esIngresoManual
          ? 'IngresoManual'
          : esAlquiler
          ? 'AlquilerConsultorio'
          : 'Sesion',
        liquidada: (esAlquiler || esIngresoManual) ? true : false,
        operador: operadorActual
      };

      if (entraCobrado) {
        nuevaSesion.cuentaDestino = cuentaInmediata;
        nuevaSesion.metodoPago = cuentaInmediata === 'Efectivo' ? 'Efectivo' : 'Transferencia';
        nuevaSesion.numeroComprobante = comprobanteInmediato.trim() || (esIngresoManual ? detalleIngresoManual.trim() : 'Cobro inmediato');
        nuevaSesion.fechaCobro = new Date().toISOString();
      }

      await guardarSesion(nuevaSesion);

      setComprobanteInmediato('');
      setDetalleIngresoManual('');
      setCobrarInmediato(false);
      setGuardadoExito(true);
      setTimeout(() => setGuardadoExito(false), 3000);

      await cargarDatos();
    } catch (error) {
      console.error('Error guardando movimiento:', error);
      alert('Error al registrar el movimiento en caja.');
    } finally {
      setCargando(false);
    }
  };

  const handleAbrirCobroSesion = (sesion: Sesion) => {
    setCobrandoSesionId(sesion.id);
    setMontoCobro(sesion.importe && sesion.importe > 0 ? String(sesion.importe) : '');
    setCuentaCobro(sesion.cuentaDestino || 'Santander');
    setMetodoCobro(sesion.metodoPago || 'Transferencia');
    setComprobanteCobro(sesion.numeroComprobante || '');
  };

  const handleConfirmarCobro = async (sesionId: string) => {
    const montoNumerico = Number(montoCobro);
    if (!montoCobro || isNaN(montoNumerico) || montoNumerico <= 0) {
      alert('Ingresá el monto cobrado (mayor a $0) para asentar el pago.');
      return;
    }

    setProcesandoCobro(true);
    try {
      await cobrarSesion(sesionId, cuentaCobro, metodoCobro, comprobanteCobro);
      await updateDoc(doc(db, 'sesiones', sesionId), {
        importe: montoNumerico,
        operador: operadorActual
      });
      setCobrandoSesionId(null);
      setMontoCobro('');
      setComprobanteCobro('');
      await cargarDatos();
    } catch (error) {
      console.error('Error cobrando sesión:', error);
      alert('No se pudo asentar el cobro.');
    } finally {
      setProcesandoCobro(false);
    }
  };

  const handleEliminarSesion = async (sesion: Sesion) => {
    const tipo = (sesion as any).tipoServicio;
    const avisoLiquidada = sesion.liquidada && tipo !== 'AlquilerConsultorio' && tipo !== 'IngresoManual'
      ? '\n\n⚠️ ATENCIÓN: Esta sesión ya figura como LIQUIDADA. Si la eliminás acá, recordá revisar Gastos Operativos si ya se transfirió el honorario.'
      : '';

    const confirmado = window.confirm(
      `¿Estás seguro/a de eliminar el registro de "${sesion.pacienteNombre}" por $${(sesion.importe || 0).toLocaleString('es-AR')}?${avisoLiquidada}`
    );
    if (!confirmado) return;

    try {
      await eliminarSesion(sesion.id);
      await cargarDatos();
    } catch (error) {
      console.error('Error eliminando registro de caja:', error);
      alert('No se pudo eliminar el movimiento.');
    }
  };

  const handleSeleccionarArchivoComprobante = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setErrorAdjunto('');
    if (!file) {
      setComprobanteAdjunto(null);
      return;
    }

    try {
      const procesado = await procesarComprobanteArchivo(file);
      setComprobanteAdjunto(procesado);
    } catch (err: any) {
      setComprobanteAdjunto(null);
      setErrorAdjunto(err?.message || 'No se pudo adjuntar el comprobante.');
      e.target.value = '';
    }
  };

  const toggleColapsarTarjeta = (id: string) => {
    setTarjetasColapsadas(prev => ({
      ...prev,
      [id]: !prev[id]
    }));
  };

  const toggleTodas = () => {
    const nuevoEstado = !todasColapsadas;
    setTodasColapsadas(nuevoEstado);
    const mapa: { [id: string]: boolean } = {};
    sesiones.forEach(s => {
      mapa[s.id] = nuevoEstado;
    });
    setTarjetasColapsadas(mapa);
  };

  const sesionesFiltradas = sesiones.filter(s => {
    if (mesSeleccionado !== 'TODOS') {
      const sMes = (s.fecha || '').slice(0, 7);
      if (sMes !== mesSeleccionado) return false;
    }

    if (filtroProfesional !== 'TODOS') {
      const coincideId = s.profesionalId === filtroProfesional;
      const coincideNombre = profesionalFiltroObj && s.profesionalNombre === profesionalFiltroObj.nombre;
      if (!coincideId && !coincideNombre) return false;
    }

    if (filtroEstado === 'Pendiente' && s.estadoPago !== 'Pendiente') return false;
    if (filtroEstado === 'Cobrado' && s.estadoPago !== 'Cobrado') return false;
    if (filtroEstado === 'AtendidasSinCobrar') {
      const asistencia = (s as any).estadoAsistencia || 'Pendiente';
      if (!(s.estadoPago === 'Pendiente' && asistencia === 'Atendida')) return false;
    }

    const coincideTexto = `${s.pacienteNombre} ${s.profesionalNombre} ${s.numeroComprobante || ''} ${(s as any).operador || ''}`
      .toLowerCase()
      .includes(busqueda.toLowerCase());

    return coincideTexto;
  });

  const sesionesParaMetricas = useMemo(() => {
    return sesiones.filter(s => {
      if (mesSeleccionado !== 'TODOS') {
        const sMes = (s.fecha || '').slice(0, 7);
        if (sMes !== mesSeleccionado) return false;
      }
      if (filtroProfesional !== 'TODOS') {
        const coincideId = s.profesionalId === filtroProfesional;
        const coincideNombre = profesionalFiltroObj && s.profesionalNombre === profesionalFiltroObj.nombre;
        if (!coincideId && !coincideNombre) return false;
      }
      return true;
    });
  }, [sesiones, mesSeleccionado, filtroProfesional, profesionalFiltroObj]);

  const gastosParaMetricas = useMemo(() => {
    return gastos.filter(g => {
      if (mesSeleccionado !== 'TODOS') {
        const gMes = (g.fechaIso || '').slice(0, 7);
        if (gMes !== mesSeleccionado) return false;
      }
      if (filtroProfesional !== 'TODOS' && profesionalFiltroObj) {
        const coincideId = (g as any).profesionalId === profesionalFiltroObj.id;
        const coincideNombre = (g as any).profesionalNombre === profesionalFiltroObj.nombre ||
          (g.notaDetalle || '').includes(profesionalFiltroObj.nombre);
        if (!coincideId && !coincideNombre) return false;
      }
      return true;
    });
  }, [gastos, mesSeleccionado, filtroProfesional, profesionalFiltroObj]);

  const totalCobrado = useMemo(() => {
    return sesionesParaMetricas
      .filter(s => s.estadoPago === 'Cobrado')
      .reduce((acc, curr) => acc + (curr.importe || 0), 0);
  }, [sesionesParaMetricas]);

  const totalEgresosPeriodo = useMemo(() => {
    return gastosParaMetricas.reduce((acc, curr) => acc + (curr.importe || 0), 0);
  }, [gastosParaMetricas]);

  const saldoNetoReal = totalCobrado - totalEgresosPeriodo;

  const totalPendiente = useMemo(() => {
    return sesionesParaMetricas
      .filter(s => s.estadoPago === 'Pendiente')
      .reduce((acc, curr) => acc + (curr.importe || 0), 0);
  }, [sesionesParaMetricas]);

  const cantidadAtendidasSinCobrar = useMemo(() => {
    return sesionesParaMetricas.filter(
      s => s.estadoPago === 'Pendiente' && ((s as any).estadoAsistencia || 'Pendiente') === 'Atendida'
    ).length;
  }, [sesionesParaMetricas]);

  const calcularPorCuenta = (cuenta: CuentaDestino) => {
    const ingresos = sesionesParaMetricas
      .filter(s => s.estadoPago === 'Cobrado' && s.cuentaDestino === cuenta)
      .reduce((acc, curr) => acc + (curr.importe || 0), 0);

    const egresos = gastosParaMetricas
      .filter(g => g.cuentaSalida === cuenta)
      .reduce((acc, curr) => acc + (curr.importe || 0), 0);

    return { ingresos, egresos, neto: ingresos - egresos };
  };

  const datosSantander = useMemo(() => calcularPorCuenta('Santander'), [sesionesParaMetricas, gastosParaMetricas]);
  const datosCiudad = useMemo(() => calcularPorCuenta('Banco Ciudad'), [sesionesParaMetricas, gastosParaMetricas]);
  const datosMercadoPago = useMemo(() => calcularPorCuenta('Mercado Pago'), [sesionesParaMetricas, gastosParaMetricas]);
  const datosEfectivo = useMemo(() => calcularPorCuenta('Efectivo'), [sesionesParaMetricas, gastosParaMetricas]);

  const sesionesPendientesFiltroSuperior = useMemo(() => {
    if (!profesionalFiltroObj) return [];
    return sesiones.filter(s => {
      const esDelProf = s.profesionalId === profesionalFiltroObj.id || s.profesionalNombre === profesionalFiltroObj.nombre;
      const tipo = (s as any).tipoServicio;
      const excluido = tipo === 'AlquilerConsultorio' || tipo === 'IngresoManual';
      return esDelProf && s.estadoPago === 'Cobrado' && !s.liquidada && !excluido;
    });
  }, [sesiones, profesionalFiltroObj]);

  const netoEstimadoBanner = useMemo(() => {
    const bruto = sesionesPendientesFiltroSuperior.reduce((acc, curr) => acc + (curr.importe || 0), 0);
    return Math.round((bruto * 60) / 100);
  }, [sesionesPendientesFiltroSuperior]);

  const sesionesDisponiblesEnModal = useMemo(() => {
    if (!profesionalALiquidar) return [];
    return sesiones.filter(s => {
      const esDelProf = s.profesionalId === profesionalALiquidar.id || s.profesionalNombre === profesionalALiquidar.nombre;
      const tipo = (s as any).tipoServicio;
      const excluido = tipo === 'AlquilerConsultorio' || tipo === 'IngresoManual';
      return esDelProf && s.estadoPago === 'Cobrado' && !s.liquidada && !excluido;
    });
  }, [sesiones, profesionalALiquidar]);

  const handleAbrirModalMasivo = () => {
    if (!profesionalFiltroObj || sesionesPendientesFiltroSuperior.length === 0) return;
    setProfesionalALiquidar({ id: profesionalFiltroObj.id, nombre: profesionalFiltroObj.nombre });
    setSesionesSeleccionadasLiquidacion(sesionesPendientesFiltroSuperior.map(s => s.id));
    setCuentaLiquidacionSalida(sesionesPendientesFiltroSuperior[0]?.cuentaDestino || 'Santander');
    setComprobanteLiquidacion('');
    setComprobanteAdjunto(null);
    setErrorAdjunto('');
    setModalLiquidacionAbierto(true);
  };

  const handleAbrirModalSesionUnica = (sesion: Sesion) => {
    setProfesionalALiquidar({ id: sesion.profesionalId, nombre: sesion.profesionalNombre });
    setSesionesSeleccionadasLiquidacion([sesion.id]);
    setCuentaLiquidacionSalida(sesion.cuentaDestino || 'Efectivo');
    setComprobanteLiquidacion('Liquidación en el momento');
    setComprobanteAdjunto(null);
    setErrorAdjunto('');
    setModalLiquidacionAbierto(true);
  };

  const toggleSeleccionSesionLiquidacion = (id: string) => {
    setSesionesSeleccionadasLiquidacion(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const sesionesElegidasParaLiquidar = useMemo(() => {
    return sesionesDisponiblesEnModal.filter(s => sesionesSeleccionadasLiquidacion.includes(s.id));
  }, [sesionesDisponiblesEnModal, sesionesSeleccionadasLiquidacion]);

  const totalRecaudadoParaLiquidar = useMemo(() => {
    return sesionesElegidasParaLiquidar.reduce((acc, curr) => acc + (curr.importe || 0), 0);
  }, [sesionesElegidasParaLiquidar]);

  const porcentajeProf = 60;
  const netoTransferir = Math.round((totalRecaudadoParaLiquidar * porcentajeProf) / 100);
  const retencionCiap = totalRecaudadoParaLiquidar - netoTransferir;

  const handleEjecutarLiquidacion = async () => {
    if (!profesionalALiquidar || sesionesElegidasParaLiquidar.length === 0) return;

    setProcesandoLiquidacion(true);
    try {
      const ids = sesionesElegidasParaLiquidar.map(s => s.id);
      await liquidarSesionesProfesional(
        ids,
        {
          id: profesionalALiquidar.id,
          nombre: profesionalALiquidar.nombre,
          porcentaje: porcentajeProf
        },
        totalRecaudadoParaLiquidar,
        netoTransferir,
        cuentaLiquidacionSalida,
        comprobanteLiquidacion.trim() || 'Liquidación Honorarios',
        comprobanteAdjunto || undefined
      );

      setLiquidacionExito(true);
      setTimeout(async () => {
        setLiquidacionExito(false);
        setModalLiquidacionAbierto(false);
        setProfesionalALiquidar(null);
        setSesionesSeleccionadasLiquidacion([]);
        setComprobanteLiquidacion('');
        setComprobanteAdjunto(null);
        setErrorAdjunto('');
        await cargarDatos();
      }, 1500);
    } catch (error) {
      console.error('Error al liquidar sesiones:', error);
      alert('Hubo un error al asentar la liquidación.');
    } finally {
      setProcesandoLiquidacion(false);
    }
  };

  const getIconoCuenta = (cuenta?: CuentaDestino) => {
    switch (cuenta) {
      case 'Efectivo':
        return <Banknote className="w-3.5 h-3.5 text-emerald-700" />;
      case 'Mercado Pago':
        return <Wallet className="w-3.5 h-3.5 text-sky-600" />;
      case 'Banco Ciudad':
        return <Landmark className="w-3.5 h-3.5 text-sky-700" />;
      default:
        return <Building className="w-3.5 h-3.5 text-[#A8532F]" />;
    }
  };

  return (
    <div className="space-y-6">
      
      {/* BANNER CIAP CON DESGLOSE MULTICUENTA Y BALANCE NETO */}
      <div className="bg-[#223D30] text-white rounded-3xl p-6 sm:p-7 shadow-xs space-y-5">
        
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5 pb-4 border-b border-[#345343]">
          <div>
            <div className="flex items-center gap-2 mb-1 flex-wrap">
              <span className="text-[11px] font-bold tracking-widest text-[#E3A382] uppercase">
                Control de Ingresos y Liquidaciones
              </span>
              <span className="text-[#8C9B91]">•</span>
              <span className="text-xs font-semibold text-emerald-200">
                {mesSeleccionado === 'TODOS' ? 'Histórico General' : formatearNombreMes(mesSeleccionado)}
              </span>
              {profesionalFiltroObj && (
                <>
                  <span className="text-[#8C9B91]">•</span>
                  <span className="text-xs font-bold text-[#E3A382] bg-[#2D4D3D] px-2.5 py-0.5 rounded-lg border border-[#3C614E]">
                    {profesionalFiltroObj.nombre}
                  </span>
                </>
              )}
            </div>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight">
              Caja y Cobranzas Multicuenta
            </h2>
            <p className="text-xs sm:text-sm text-[#C8D6CF] mt-1 max-w-2xl">
              Trazabilidad en tiempo real de ingresos, egresos por liquidaciones/gastos y saldo neto disponible.
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="bg-[#2D4D3D] px-3.5 py-2 rounded-2xl border border-[#3C614E]">
              <span className="text-[10px] font-bold tracking-wider uppercase text-amber-200 block">
                Pendiente Cobro
              </span>
              <span className="text-sm font-bold font-mono text-amber-300">
                $ {totalPendiente.toLocaleString('es-AR')}
              </span>
            </div>

            <div className="bg-[#2D4D3D] px-3.5 py-2 rounded-2xl border border-[#3C614E]">
              <span className="text-[10px] font-bold tracking-wider uppercase text-[#C8D6CF] block">
                Total Ingresado
              </span>
              <span className="text-sm font-bold font-mono text-white">
                $ {totalCobrado.toLocaleString('es-AR')}
              </span>
            </div>

            <div className="bg-[#2D4D3D] px-3.5 py-2 rounded-2xl border border-[#3C614E]">
              <span className="text-[10px] font-bold tracking-wider uppercase text-rose-200 block">
                Egresos / Liq.
              </span>
              <span className="text-sm font-bold font-mono text-rose-300">
                - $ {totalEgresosPeriodo.toLocaleString('es-AR')}
              </span>
            </div>

            <div className="bg-[#1A2E24] px-4 py-2 rounded-2xl border border-emerald-500/40">
              <span className="text-[10px] font-bold tracking-wider uppercase text-emerald-300 block">
                Saldo Neto Real
              </span>
              <span className="text-base sm:text-lg font-bold font-mono text-emerald-200">
                $ {saldoNetoReal.toLocaleString('es-AR')}
              </span>
            </div>

            {profesionalFiltroObj && (
              <button
                type="button"
                onClick={handleAbrirModalMasivo}
                disabled={sesionesPendientesFiltroSuperior.length === 0}
                className="flex items-center gap-2 px-4 py-2.5 bg-[#A8532F] hover:bg-[#914524] text-white rounded-2xl text-xs font-bold tracking-wide transition-all shadow-md hover:shadow-lg disabled:opacity-40 cursor-pointer"
              >
                <Receipt className="w-4 h-4" />
                <span>
                  {sesionesPendientesFiltroSuperior.length > 0 
                    ? `Liquidar Honorarios ($${netoEstimadoBanner.toLocaleString('es-AR')})` 
                    : 'Honorarios al Día'}
                </span>
              </button>
            )}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#C8D6CF]">
              {profesionalFiltroObj 
                ? `Balance de ${profesionalFiltroObj.nombre} por cuenta:` 
                : 'Balance por cuenta (Ingresos - Egresos = Saldo Real):'}
            </span>
            <span className="text-[10px] text-[#A0B5AA] hidden sm:inline">
              Descuenta automáticamente liquidaciones y gastos abonados desde cada cuenta
            </span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-[#284638] border border-[#385B49] rounded-2xl p-3">
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2">
                  <div className="w-5 h-5 rounded-lg bg-[#E20613]/20 flex items-center justify-center text-[#FF6B6B]">
                    <Building className="w-3 h-3" />
                  </div>
                  <span className="text-[11px] font-semibold text-[#E8F0EC]">Santander</span>
                </div>
                <span className="text-[10px] font-mono text-[#A0B5AA]">
                  Ing: ${datosSantander.ingresos.toLocaleString('es-AR')}
                </span>
              </div>
              <span className="text-base sm:text-lg font-bold font-mono text-white block">
                $ {datosSantander.neto.toLocaleString('es-AR')}
              </span>
              {datosSantander.egresos > 0 && (
                <span className="text-[10px] font-mono text-rose-300 block">
                  Egresos: -${datosSantander.egresos.toLocaleString('es-AR')}
                </span>
              )}
            </div>

            <div className="bg-[#284638] border border-[#385B49] rounded-2xl p-3">
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2">
                  <div className="w-5 h-5 rounded-lg bg-sky-500/20 flex items-center justify-center text-sky-300">
                    <Landmark className="w-3 h-3" />
                  </div>
                  <span className="text-[11px] font-semibold text-[#E8F0EC]">Banco Ciudad</span>
                </div>
                <span className="text-[10px] font-mono text-[#A0B5AA]">
                  Ing: ${datosCiudad.ingresos.toLocaleString('es-AR')}
                </span>
              </div>
              <span className="text-base sm:text-lg font-bold font-mono text-white block">
                $ {datosCiudad.neto.toLocaleString('es-AR')}
              </span>
              {datosCiudad.egresos > 0 && (
                <span className="text-[10px] font-mono text-rose-300 block">
                  Egresos: -${datosCiudad.egresos.toLocaleString('es-AR')}
                </span>
              )}
            </div>

            <div className="bg-[#284638] border border-[#385B49] rounded-2xl p-3">
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2">
                  <div className="w-5 h-5 rounded-lg bg-[#009EE3]/20 flex items-center justify-center text-[#55C5FF]">
                    <Wallet className="w-3 h-3" />
                  </div>
                  <span className="text-[11px] font-semibold text-[#E8F0EC]">Mercado Pago</span>
                </div>
                <span className="text-[10px] font-mono text-[#A0B5AA]">
                  Ing: ${datosMercadoPago.ingresos.toLocaleString('es-AR')}
                </span>
              </div>
              <span className="text-base sm:text-lg font-bold font-mono text-white block">
                $ {datosMercadoPago.neto.toLocaleString('es-AR')}
              </span>
              {datosMercadoPago.egresos > 0 && (
                <span className="text-[10px] font-mono text-rose-300 block">
                  Egresos: -${datosMercadoPago.egresos.toLocaleString('es-AR')}
                </span>
              )}
            </div>

            <div className="bg-[#284638] border border-[#385B49] rounded-2xl p-3">
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2">
                  <div className="w-5 h-5 rounded-lg bg-emerald-500/20 flex items-center justify-center text-emerald-300">
                    <Banknote className="w-3 h-3" />
                  </div>
                  <span className="text-[11px] font-semibold text-[#E8F0EC]">Efectivo (Caja)</span>
                </div>
                <span className="text-[10px] font-mono text-[#A0B5AA]">
                  Ing: ${datosEfectivo.ingresos.toLocaleString('es-AR')}
                </span>
              </div>
              <span className="text-base sm:text-lg font-bold font-mono text-emerald-200 block">
                $ {datosEfectivo.neto.toLocaleString('es-AR')}
              </span>
              {datosEfectivo.egresos > 0 && (
                <span className="text-[10px] font-mono text-rose-300 block">
                  Egresos: -${datosEfectivo.egresos.toLocaleString('es-AR')}
                </span>
              )}
            </div>
          </div>
        </div>

      </div>

      {/* Grid: Formulario Izquierdo Fijo + Lista Derecha con Scroll */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        
        {/* Columna Izquierda Fija */}
        <div className="xl:col-span-5 bg-white border border-[#E8E3DA] rounded-3xl p-6 shadow-xs xl:sticky xl:top-24 space-y-4">
          
          <div className="flex items-center justify-between pb-4 border-b border-[#F0EBE3]">
            <div className="flex items-center gap-3">
              <div className={`w-9 h-9 rounded-2xl text-white flex items-center justify-center shrink-0 shadow-xs ${
                tipoRegistro === 'IngresoManual' ? 'bg-sky-700' : 'bg-[#A8532F]'
              }`}>
                {tipoRegistro === 'IngresoManual' ? <ArrowDownToLine className="w-4 h-4" /> : <CreditCard className="w-4 h-4" />}
              </div>
              <div>
                <h3 className="text-sm font-bold text-[#1E2923]">
                  {tipoRegistro === 'Sesion'
                    ? 'Asentar Sesión'
                    : tipoRegistro === 'AlquilerConsultorio'
                    ? 'Alquiler de Consultorio'
                    : 'Ingreso / Reintegro de Caja'}
                </h3>
                <p className="text-[11px] text-[#6F7D74]">
                  {tipoRegistro === 'Sesion'
                    ? 'Conexión directa paciente-psicólogo'
                    : tipoRegistro === 'AlquilerConsultorio'
                    ? 'Ingreso directo a CIAP por uso de sala'
                    : 'Reposiciones, reintegros o aportes externos'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setMostrarAgendaRef(!mostrarAgendaRef)}
              className="text-[11px] font-bold text-[#223D30] hover:text-[#A8532F] flex items-center gap-1 cursor-pointer bg-[#FAF8F5] px-2.5 py-1.5 rounded-xl border border-[#DDD6CC] transition-colors"
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>{mostrarAgendaRef ? 'Ocultar' : 'Disponibilidad'}</span>
            </button>
          </div>

          {/* SELECTOR DE TIPO DE INGRESO (3 PESTAÑAS) */}
          <div className="grid grid-cols-3 gap-1 bg-[#FAF8F5] p-1 rounded-2xl border border-[#DDD6CC]">
            <button
              type="button"
              onClick={() => setTipoRegistro('Sesion')}
              className={`flex items-center justify-center gap-1 py-2 px-1.5 rounded-xl text-[10px] sm:text-[11px] font-bold transition-all cursor-pointer ${
                tipoRegistro === 'Sesion'
                  ? 'bg-[#223D30] text-white shadow-2xs'
                  : 'text-[#6F7D74] hover:text-[#1E2923]'
              }`}
            >
              <User className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Sesión</span>
            </button>

            <button
              type="button"
              onClick={() => setTipoRegistro('AlquilerConsultorio')}
              className={`flex items-center justify-center gap-1 py-2 px-1.5 rounded-xl text-[10px] sm:text-[11px] font-bold transition-all cursor-pointer ${
                tipoRegistro === 'AlquilerConsultorio'
                  ? 'bg-[#A8532F] text-white shadow-2xs'
                  : 'text-[#6F7D74] hover:text-[#1E2923]'
              }`}
            >
              <DoorOpen className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Alquiler</span>
            </button>

            <button
              type="button"
              onClick={() => setTipoRegistro('IngresoManual')}
              className={`flex items-center justify-center gap-1 py-2 px-1.5 rounded-xl text-[10px] sm:text-[11px] font-bold transition-all cursor-pointer ${
                tipoRegistro === 'IngresoManual'
                  ? 'bg-sky-700 text-white shadow-2xs'
                  : 'text-[#6F7D74] hover:text-[#1E2923]'
              }`}
            >
              <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Ingreso</span>
            </button>
          </div>

          {mostrarAgendaRef && (
            <div className="bg-[#FAF8F5] border border-[#DDD6CC] p-3 rounded-2xl space-y-2 max-h-52 overflow-y-auto text-xs animate-in fade-in duration-100">
              <div className="text-[11px] font-bold text-[#1E2923] flex items-center justify-between pb-1 border-b border-[#E8E3DA]">
                <span className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#A8532F]" />
                  <span>Días y Franjas de los Profesionales</span>
                </span>
                <span className="text-[10px] text-[#6F7D74]">Consulta de recepción</span>
              </div>
              {profesionales.map(p => (
                <div key={p.id} className="bg-white p-2.5 rounded-xl border border-[#E8E3DA] flex items-center justify-between gap-2 shadow-2xs">
                  <div>
                    <span className="font-bold text-[#1E2923] text-xs block">{p.nombre}</span>
                    <span className="text-[11px] text-[#6F7D74] block mt-0.5">
                      <strong className="text-[#223D30]">{p.diasAtencion}</strong> · {p.horarios}
                    </span>
                  </div>
                  <span className="text-[10px] font-bold text-[#223D30] bg-[#EBF2EE] border border-[#C5D9CD] px-2 py-0.5 rounded-md shrink-0">
                    {p.modalidad}
                  </span>
                </div>
              ))}
            </div>
          )}

          {guardadoExito && (
            <div className="p-3 bg-[#EAF5EF] border border-[#BCE1CC] text-[#1E5C38] rounded-2xl text-xs font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#2E8B57]" />
              <span>
                {tipoRegistro === 'Sesion'
                  ? '¡Sesión registrada en el sistema!'
                  : tipoRegistro === 'AlquilerConsultorio'
                  ? '¡Alquiler de consultorio registrado en caja!'
                  : '¡Ingreso / reintegro sumado a la caja!'}
              </span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            
            {tipoRegistro === 'Sesion' && (
              <div className="relative" ref={dropdownRef}>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[#3C4A42] mb-1">
                  Paciente de Admisión
                </label>

                <div
                  onClick={() => setDropdownPacienteAbierto(!dropdownPacienteAbierto)}
                  className="w-full px-3 py-2 bg-[#FAF8F5] hover:bg-white border border-[#DDD6CC] rounded-xl text-xs cursor-pointer flex items-center justify-between transition-colors shadow-2xs"
                >
                  {pacienteSeleccionadoObj ? (
                    <div className="truncate">
                      <span className="font-bold text-[#1E2923]">
                        {pacienteSeleccionadoObj.nombre} {pacienteSeleccionadoObj.apellido}
                      </span>
                      <span className="text-[#6F7D74] ml-2 font-mono text-[11px]">
                        (DNI: {pacienteSeleccionadoObj.dni})
                      </span>
                    </div>
                  ) : (
                    <span className="text-zinc-400">Seleccionar o buscar paciente...</span>
                  )}
                  <div className="flex items-center gap-1 shrink-0 ml-2 text-[#A8532F] font-bold text-[11px]">
                    <span>Buscar</span>
                    <ChevronDown className="w-3.5 h-3.5" />
                  </div>
                </div>

                {dropdownPacienteAbierto && (
                  <div className="absolute top-full left-0 right-0 mt-1 z-40 bg-white border border-[#DDD6CC] rounded-2xl shadow-xl p-2 space-y-2 animate-in fade-in duration-100">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        autoFocus
                        value={textoBusquedaPaciente}
                        onChange={(e) => setTextoBusquedaPaciente(e.target.value)}
                        placeholder="Escribí nombre, apellido o DNI..."
                        className="w-full pl-8 pr-3 py-1.5 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-medium text-[#1E2923] focus:outline-none focus:ring-2 focus:ring-[#223D30] focus:bg-white"
                      />
                    </div>

                    <div className="max-h-48 overflow-y-auto space-y-1 pr-1">
                      {pacientesPrediccion.length === 0 ? (
                        <div className="p-3 text-center text-xs text-zinc-400">
                          No se encontraron pacientes con ese nombre o DNI.
                        </div>
                      ) : (
                        pacientesPrediccion.map((p) => {
                          const prof = profesionales.find(pr => pr.id === p.profesionalId);
                          const seleccionado = p.id === pacienteSeleccionadoId;

                          return (
                            <div
                              key={p.id}
                              onClick={() => handleSeleccionarPaciente(p)}
                              className={`p-2 rounded-xl text-xs cursor-pointer flex items-center justify-between transition-colors ${
                                seleccionado 
                                  ? 'bg-[#223D30] text-white font-bold' 
                                  : 'hover:bg-[#F7F5F0] text-[#1E2923]'
                              }`}
                            >
                              <div>
                                <span className="block font-semibold">
                                  {p.nombre} {p.apellido}
                                </span>
                                <span className={`text-[10px] font-mono ${seleccionado ? 'text-emerald-200' : 'text-[#6F7D74]'}`}>
                                  DNI: {p.dni} · Psic: {prof ? prof.nombre : 'Sin asignar'}
                                </span>
                              </div>
                              <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold ${
                                seleccionado ? 'bg-[#182C22] text-white' : 'bg-[#EFECE6] text-[#4A554E]'
                              }`}>
                                {p.modalidad}
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {tipoRegistro === 'AlquilerConsultorio' && (
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[#3C4A42] mb-1">
                  Concepto / Franja de Alquiler
                </label>
                <input
                  type="text"
                  required
                  value={detalleAlquiler}
                  onChange={(e) => setDetalleAlquiler(e.target.value)}
                  placeholder="Ej: Alquiler Consultorio 2 (3 horas)"
                  className="w-full px-3 py-2 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-semibold text-[#1E2923] focus:outline-none focus:ring-2 focus:ring-[#223D30] focus:bg-white"
                />
                <span className="text-[10px] text-[#A8532F] font-semibold block mt-1">
                  El 100% queda registrado como ingreso directo de CIAP (no suma honorarios a liquidar).
                </span>
              </div>
            )}

            {tipoRegistro === 'IngresoManual' && (
              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[#3C4A42] mb-1">
                    Categoría (elegí o escribí una nueva)
                  </label>
                  <input
                    type="text"
                    required
                    list="categorias-ingreso-ciap"
                    value={categoriaIngreso}
                    onChange={(e) => setCategoriaIngreso(e.target.value)}
                    placeholder="Ej: Reintegro de Caja, Aporte Sandra..."
                    className="w-full px-3 py-2 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-semibold text-[#1E2923] focus:outline-none focus:ring-2 focus:ring-sky-700 focus:bg-white"
                  />
                  <datalist id="categorias-ingreso-ciap">
                    {categoriasIngresoDisponibles.map((cat) => (
                      <option key={cat} value={cat} />
                    ))}
                  </datalist>
                  <span className="text-[10px] text-sky-700 font-semibold block mt-1">
                    Si escribís una categoría nueva, se guarda automáticamente para próximas veces.
                  </span>
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[#3C4A42] mb-1">
                    ¿Qué sucedió? (Detalle obligatorio)
                  </label>
                  <textarea
                    required
                    rows={2}
                    value={detalleIngresoManual}
                    onChange={(e) => setDetalleIngresoManual(e.target.value)}
                    placeholder="Ej: Se reintegran $30.000 retirados el lunes / Sandra aporta diferencia para completar alquiler..."
                    className="w-full px-3 py-2 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-medium text-[#1E2923] focus:outline-none focus:ring-2 focus:ring-sky-700 focus:bg-white resize-none"
                  />
                </div>
              </div>
            )}

            {tipoRegistro !== 'IngresoManual' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className={tipoRegistro === 'AlquilerConsultorio' ? 'sm:col-span-2' : ''}>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[#3C4A42] mb-1">
                    {tipoRegistro === 'Sesion' ? 'Profesional' : 'Profesional que Alquila'}
                  </label>
                  <select
                    value={profesionalId}
                    onChange={(e) => setProfesionalId(e.target.value)}
                    className="w-full px-3 py-2 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-semibold text-[#1E2923] focus:outline-none focus:ring-2 focus:ring-[#223D30] focus:bg-white cursor-pointer"
                  >
                    {profesionales.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nombre}
                      </option>
                    ))}
                  </select>
                </div>

                {tipoRegistro === 'Sesion' && (
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-[#3C4A42] mb-1">
                      Modalidad de la Sesión
                    </label>
                    <select
                      value={modalidad}
                      onChange={(e) => setModalidad(e.target.value as Modalidad)}
                      className="w-full px-3 py-2 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-semibold text-[#1E2923] focus:outline-none focus:ring-2 focus:ring-[#223D30] focus:bg-white cursor-pointer"
                    >
                      <option value="Presencial">Presencial (Sede CIAP)</option>
                      <option value="Virtual">Virtual (Online)</option>
                    </select>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[10px] font-bold uppercase text-[#3C4A42] mb-1">
                  Fecha
                </label>
                <input
                  type="date"
                  required
                  value={fechaTurno}
                  onChange={(e) => setFechaTurno(e.target.value)}
                  className="w-full px-2 py-1.5 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-medium"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase text-[#3C4A42] mb-1">
                  Hora
                </label>
                <input
                  type="time"
                  required
                  value={horaTurno}
                  onChange={(e) => setHoraTurno(e.target.value)}
                  className="w-full px-2 py-1.5 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-medium"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase text-[#3C4A42] mb-1">
                  {tipoRegistro === 'Sesion' ? 'Arancel ($)' : 'Monto ($)'}
                </label>
                <input
                  type="number"
                  required
                  min="1"
                  value={importe}
                  onChange={(e) => setImporte(e.target.value)}
                  placeholder="30000"
                  className="w-full px-2 py-1.5 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-mono font-bold"
                />
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px] text-[#6F7D74] pt-1 px-1">
              <span className="flex items-center gap-1 font-medium">
                <UserCheck className="w-3.5 h-3.5 text-[#223D30]" />
                <span>Registrado por:</span>
              </span>
              <strong className="text-[#1E2923] font-semibold">{operadorActual}</strong>
            </div>

            <div className="pt-2 border-t border-[#F0EBE3]">
              {tipoRegistro !== 'IngresoManual' ? (
                <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-[#1E2923]">
                  <input
                    type="checkbox"
                    checked={cobrarInmediato}
                    onChange={(e) => setCobrarInmediato(e.target.checked)}
                    className="w-4 h-4 rounded text-[#223D30] focus:ring-0 cursor-pointer"
                  />
                  <span>
                    {tipoRegistro === 'Sesion' 
                      ? '¿Ya se encuentra cobrada esta sesión?' 
                      : '¿Ya abonó el alquiler del consultorio?'}
                  </span>
                </label>
              ) : (
                <span className="text-xs font-bold text-sky-800 block">
                  Este monto se suma de inmediato a la cuenta seleccionada:
                </span>
              )}

              {(cobrarInmediato || tipoRegistro === 'IngresoManual') && (
                <div className="mt-3 p-3 bg-[#FAF8F5] rounded-xl border border-[#DDD6CC] space-y-2">
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-[#6F7D74] mb-1">
                      Cuenta donde ingresó el dinero
                    </label>
                    <select
                      value={cuentaInmediata}
                      onChange={(e) => setCuentaInmediata(e.target.value as CuentaDestino)}
                      className="w-full px-2 py-1.5 bg-white border border-[#DDD6CC] rounded-xl text-xs font-semibold cursor-pointer"
                    >
                      <option value="Efectivo">Efectivo (Recepción / Caja)</option>
                      <option value="Santander">Banco Santander</option>
                      <option value="Banco Ciudad">Banco Ciudad</option>
                      <option value="Mercado Pago">Mercado Pago</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold uppercase text-[#6F7D74] mb-1">
                      N° de Comprobante / Referencia (Opcional)
                    </label>
                    <input
                      type="text"
                      value={comprobanteInmediato}
                      onChange={(e) => setComprobanteInmediato(e.target.value)}
                      placeholder="Ej: Transf. 984512 o Efectivo en mano"
                      className="w-full px-2 py-1.5 bg-white border border-[#DDD6CC] rounded-xl text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={cargando}
              className={`w-full mt-2 py-3 text-white rounded-xl text-xs font-bold tracking-wide transition-all shadow-md hover:shadow-lg disabled:opacity-50 cursor-pointer ${
                tipoRegistro === 'IngresoManual'
                  ? 'bg-sky-700 hover:bg-sky-800'
                  : 'bg-[#A8532F] hover:bg-[#914524]'
              }`}
            >
              {cargando 
                ? 'Guardando en la nube...' 
                : tipoRegistro === 'Sesion'
                ? 'Registrar Sesión'
                : tipoRegistro === 'AlquilerConsultorio'
                ? 'Registrar Alquiler de Consultorio'
                : 'Registrar Ingreso / Reintegro'}
            </button>
          </form>
        </div>

        {/* Columna Derecha con Scroll */}
        <div className="xl:col-span-7 bg-white border border-[#E8E3DA] rounded-3xl p-6 shadow-xs">
          
          <div className="space-y-4 mb-5 pb-4 border-b border-[#F0EBE3]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#1E2923]">Registro de Ingresos y Sesiones</h3>
                <p className="text-[11px] text-[#6F7D74]">
                  Total del período: <strong className="text-[#1E2923]">{sesionesFiltradas.length}</strong> movimientos
                </p>
              </div>

              <div className="flex items-center gap-2 bg-[#FAF8F5] border border-[#DDD6CC] px-3 py-1.5 rounded-2xl">
                <CalendarDays className="w-4 h-4 text-[#A8532F] shrink-0" />
                <select
                  value={mesSeleccionado}
                  onChange={(e) => setMesSeleccionado(e.target.value)}
                  className="bg-transparent text-xs font-bold text-[#1E2923] focus:outline-none cursor-pointer"
                >
                  {mesesDisponibles.map((clave) => (
                    <option key={clave} value={clave}>
                      {formatearNombreMes(clave)} {clave === mesActualKey ? '(Actual)' : ''}
                    </option>
                  ))}
                  <option value="TODOS">Ver Histórico Completo</option>
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <select
                value={filtroProfesional}
                onChange={(e) => setFiltroProfesional(e.target.value)}
                className="px-2.5 py-1.5 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-semibold text-[#1E2923] focus:outline-none cursor-pointer"
              >
                <option value="TODOS">Todos los Psicólogos</option>
                {profesionales.map(p => (
                  <option key={p.id} value={p.id}>{p.nombre}</option>
                ))}
              </select>

              <div className="flex items-center bg-[#FAF8F5] border border-[#DDD6CC] p-1 rounded-xl text-[11px] font-semibold flex-wrap gap-0.5">
                <button
                  type="button"
                  onClick={() => setFiltroEstado('Todos')}
                  className={`px-2 py-1 rounded-lg transition-all cursor-pointer ${
                    filtroEstado === 'Todos' ? 'bg-[#223D30] text-white shadow-2xs' : 'text-[#6F7D74]'
                  }`}
                >
                  Todos
                </button>
                <button
                  type="button"
                  onClick={() => setFiltroEstado('Pendiente')}
                  className={`px-2 py-1 rounded-lg transition-all cursor-pointer ${
                    filtroEstado === 'Pendiente' ? 'bg-amber-700 text-white shadow-2xs' : 'text-[#6F7D74]'
                  }`}
                >
                  Pendientes
                </button>
                <button
                  type="button"
                  onClick={() => setFiltroEstado('AtendidasSinCobrar')}
                  className={`px-2 py-1 rounded-lg transition-all cursor-pointer flex items-center gap-1 ${
                    filtroEstado === 'AtendidasSinCobrar'
                      ? 'bg-[#A8532F] text-white shadow-2xs'
                      : 'text-[#A8532F] hover:bg-[#FAF0E6]'
                  }`}
                >
                  <span>Atendidas sin cobrar</span>
                  {cantidadAtendidasSinCobrar > 0 && (
                    <span className={`px-1.5 py-0.2 rounded-full text-[9px] font-mono font-bold ${
                      filtroEstado === 'AtendidasSinCobrar' ? 'bg-white text-[#A8532F]' : 'bg-[#FAF0E6] text-[#A8532F]'
                    }`}>
                      {cantidadAtendidasSinCobrar}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setFiltroEstado('Cobrado')}
                  className={`px-2 py-1 rounded-lg transition-all cursor-pointer ${
                    filtroEstado === 'Cobrado' ? 'bg-emerald-800 text-white shadow-2xs' : 'text-[#6F7D74]'
                  }`}
                >
                  Cobrados
                </button>
              </div>

              <button
                type="button"
                onClick={toggleTodas}
                title={todasColapsadas ? "Expandir todas" : "Plegar a cápsula"}
                className="flex items-center gap-1 px-2.5 py-1.5 bg-[#FAF8F5] border border-[#DDD6CC] hover:bg-[#EFECE6] text-[#4A554E] rounded-xl text-xs font-semibold cursor-pointer"
              >
                {todasColapsadas ? (
                  <>
                    <ChevronsUpDown className="w-3.5 h-3.5 text-[#A8532F]" />
                    <span className="hidden sm:inline">Expandir</span>
                  </>
                ) : (
                  <>
                    <ChevronsDownUp className="w-3.5 h-3.5 text-[#223D30]" />
                    <span className="hidden sm:inline">Plegar</span>
                  </>
                )}
              </button>

              <div className="relative w-full sm:w-40">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                  placeholder="Buscar..."
                  className="w-full pl-8 pr-2.5 py-1.5 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-medium text-[#1E2923] placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-[#223D30] focus:bg-white"
                />
              </div>
            </div>
          </div>

          <div className="overflow-y-auto max-h-[calc(100vh-320px)] pr-1 space-y-2.5">
            {sesionesFiltradas.length === 0 ? (
              <div className="py-16 text-center text-[#8C9B91] text-xs">
                No hay movimientos registrados en el período seleccionado.
              </div>
            ) : (
              sesionesFiltradas.map((sesion) => {
                const estaColapsada = tarjetasColapsadas[sesion.id] ?? false;
                const estaCobrando = cobrandoSesionId === sesion.id;
                const esCobrado = sesion.estadoPago === 'Cobrado';
                const tipoServicio = (sesion as any).tipoServicio;
                const esAlquiler = tipoServicio === 'AlquilerConsultorio';
                const esIngresoManual = tipoServicio === 'IngresoManual';
                const asistencia = (sesion as any).estadoAsistencia || 'Pendiente';
                const yaLiquidada = sesion.liquidada ?? false;
                const operadorSesion = (sesion as any).operador || 'Recepción CIAP';
                const fechaToma = sesion.fechaRegistro || '';

                return (
                  <div 
                    key={sesion.id} 
                    className="border border-[#EFECE6] bg-[#FCFBF9] hover:bg-white hover:border-[#DDD6CC] rounded-2xl p-3.5 sm:p-4 transition-all duration-150 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-sm font-bold text-[#1E2923]">
                            {sesion.pacienteNombre}
                          </h4>

                          {esIngresoManual ? (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 text-sky-800 border border-sky-200">
                              Ingreso / Reintegro (Caja)
                            </span>
                          ) : esAlquiler ? (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#FAF0E6] text-[#A8532F] border border-[#F0D5C3]">
                              Alquiler Consultorio (100% CIAP)
                            </span>
                          ) : (
                            <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                              sesion.modalidad === 'Presencial' 
                                ? 'bg-[#EBF2EE] text-[#223D30] border border-[#C5D9CD]'
                                : 'bg-[#F5EFEA] text-[#A8532F] border border-[#E9D7C9]'
                            }`}>
                              {sesion.modalidad}
                            </span>
                          )}

                          {!esAlquiler && !esIngresoManual && (
                            <>
                              {asistencia === 'Atendida' && (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#EAF5EF] text-[#1E5C38] border border-[#BCE1CC]">
                                  ✓ Atendida
                                </span>
                              )}
                              {asistencia === 'Pendiente' && (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                  ⏳ Sin confirmar por prof.
                                </span>
                              )}
                              {asistencia === 'No se conectó' && (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 text-rose-800 border border-rose-200">
                                  ✕ Ausente / No se conectó
                                </span>
                              )}
                              {asistencia === 'Suspendida' && (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-zinc-100 text-zinc-700 border border-zinc-300">
                                  Suspendida
                                </span>
                              )}
                              {asistencia === 'Reprogramar' && (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 text-sky-800 border border-sky-200">
                                  Reprogramada
                                </span>
                              )}
                            </>
                          )}

                          {esCobrado && !esAlquiler && !esIngresoManual && (
                            yaLiquidada ? (
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#EAF5EF] text-[#1E5C38] border border-[#BCE1CC] flex items-center gap-1">
                                <BadgeCheck className="w-3 h-3 text-[#2E8B57]" />
                                <span>Liquidada {sesion.fechaLiquidacion ? `· ${sesion.fechaLiquidacion.slice(0, 10)}` : ''}</span>
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                Pendiente de Liquidar
                              </span>
                            )
                          )}
                        </div>

                        <div className="flex items-center gap-2 mt-1 text-[11px] text-[#6F7D74] font-mono flex-wrap">
                          <span>
                            {esIngresoManual ? 'Destino:' : 'Psic:'}{' '}
                            <strong className="text-[#1E2923] font-sans">{sesion.profesionalNombre}</strong>
                          </span>
                          <span>•</span>
                          <span className="flex items-center gap-1 text-[#223D30]">
                            <Calendar className="w-3 h-3 text-[#A8532F]" />
                            {sesion.fecha} a las {sesion.hora} hs
                          </span>
                          <span>•</span>
                          <span className="font-sans text-[#4A554E] flex items-center gap-1">
                            <UserCheck className="w-3 h-3 text-[#223D30]" />
                            <span>Reg: <strong className="text-[#1E2923]">{operadorSesion}</strong></span>
                          </span>
                          {fechaToma && (
                            <>
                              <span>•</span>
                              <span className="text-[10px] text-zinc-400">
                                ({fechaToma})
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                        <div className="text-right">
                          <span className={`inline-block px-2.5 py-0.5 rounded-md text-[10px] font-bold ${
                            esCobrado 
                              ? 'bg-[#EAF5EF] text-[#1E5C38] border border-[#BCE1CC]'
                              : 'bg-amber-50 text-amber-800 border border-amber-200'
                          }`}>
                            {esIngresoManual ? 'Ingresado' : sesion.estadoPago}
                          </span>
                          <span className="block text-sm sm:text-base font-bold font-mono text-[#1E2923] mt-0.5">
                            $ {(sesion.importe || 0).toLocaleString('es-AR')}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleEliminarSesion(sesion)}
                          title="Eliminar movimiento de caja"
                          className="p-1.5 rounded-lg hover:bg-rose-50 text-zinc-400 hover:text-rose-600 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>

                        <button
                          type="button"
                          onClick={() => toggleColapsarTarjeta(sesion.id)}
                          className="p-1 rounded-lg hover:bg-[#EFECE6] text-[#6F7D74] hover:text-[#1E2923] transition-colors cursor-pointer"
                        >
                          {estaColapsada ? (
                            <ChevronDown className="w-4 h-4 text-[#A8532F]" />
                          ) : (
                            <ChevronUp className="w-4 h-4 text-[#223D30]" />
                          )}
                        </button>
                      </div>
                    </div>

                    {!estaColapsada && (
                      <div className="mt-3 pt-2.5 border-t border-[#F0EBE3]">
                        {esCobrado ? (
                          <div className="flex items-center justify-between text-xs text-[#5C6B61] flex-wrap gap-2">
                            <div className="flex items-center gap-2">
                              <span className="flex items-center gap-1 font-semibold text-[#1E2923]">
                                {getIconoCuenta(sesion.cuentaDestino)}
                                {sesion.cuentaDestino}
                              </span>
                              <span>•</span>
                              <span>Comp / Detalle: <strong className="font-mono text-[#1E2923]">{sesion.numeroComprobante || 'S/N'}</strong></span>
                            </div>

                            <div className="flex items-center gap-2.5">
                              {!esAlquiler && !esIngresoManual && !yaLiquidada && (
                                <button
                                  type="button"
                                  onClick={() => handleAbrirModalSesionUnica(sesion)}
                                  className="px-2.5 py-1 bg-[#A8532F] hover:bg-[#914524] text-white text-[11px] font-bold rounded-lg transition-all cursor-pointer shadow-2xs flex items-center gap-1"
                                >
                                  <Receipt className="w-3 h-3" />
                                  <span>Liquidar ahora (60%)</span>
                                </button>
                              )}
                              <span className="text-[10px] text-[#8C9B91] font-mono">
                                {sesion.fechaCobro || 'Cobrado'}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div>
                            {!estaCobrando ? (
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className={`text-xs font-medium flex items-center gap-1 ${
                                  asistencia === 'Atendida' ? 'text-[#A8532F] font-semibold' : 'text-amber-800'
                                }`}>
                                  <AlertCircle className={`w-3.5 h-3.5 ${
                                    asistencia === 'Atendida' ? 'text-[#A8532F]' : 'text-amber-600'
                                  }`} />
                                  {asistencia === 'Atendida'
                                    ? 'Atendida por el profesional — reclamar o asentar cobro en este turno'
                                    : 'Pendiente de ingreso a cuentas del estudio'}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleAbrirCobroSesion(sesion)}
                                  className="px-3 py-1 bg-[#223D30] hover:bg-[#182C22] text-white text-xs font-bold rounded-xl transition-all cursor-pointer shadow-2xs"
                                >
                                  Asentar Cobro
                                </button>
                              </div>
                            ) : (
                              <div className="bg-[#FAF8F5] border border-[#DDD6CC] p-3 rounded-xl space-y-2.5">
                                <span className="text-xs font-bold text-[#1E2923] block">
                                  Asentar Pago sobre este Turno
                                </span>

                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                  <div>
                                    <label className="block text-[10px] font-bold uppercase text-[#6F7D74] mb-1">
                                      Monto cobrado ($)
                                    </label>
                                    <input
                                      type="number"
                                      min="1"
                                      required
                                      value={montoCobro}
                                      onChange={(e) => setMontoCobro(e.target.value)}
                                      placeholder="Ej: 50000"
                                      className="w-full px-2 py-1 bg-white border border-[#DDD6CC] rounded-lg text-xs font-mono font-bold text-[#1E2923]"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[10px] font-bold uppercase text-[#6F7D74] mb-1">
                                      Cuenta donde ingresó
                                    </label>
                                    <select
                                      value={cuentaCobro}
                                      onChange={(e) => setCuentaCobro(e.target.value as CuentaDestino)}
                                      className="w-full px-2 py-1 bg-white border border-[#DDD6CC] rounded-lg text-xs font-semibold cursor-pointer"
                                    >
                                      <option value="Santander">Banco Santander</option>
                                      <option value="Banco Ciudad">Banco Ciudad</option>
                                      <option value="Mercado Pago">Mercado Pago</option>
                                      <option value="Efectivo">Efectivo (Recepción)</option>
                                    </select>
                                  </div>

                                  <div>
                                    <label className="block text-[10px] font-bold uppercase text-[#6F7D74] mb-1">
                                      N° de Comprobante / Referencia
                                    </label>
                                    <input
                                      type="text"
                                      value={comprobanteCobro}
                                      onChange={(e) => setComprobanteCobro(e.target.value)}
                                      placeholder="Ej: Tr. 45892 o Efectivo"
                                      className="w-full px-2 py-1 bg-white border border-[#DDD6CC] rounded-lg text-xs"
                                    />
                                  </div>
                                </div>

                                <div className="flex justify-end gap-2 pt-1">
                                  <button
                                    type="button"
                                    onClick={() => setCobrandoSesionId(null)}
                                    className="px-2.5 py-1 text-zinc-500 hover:text-zinc-800 text-[11px] font-semibold cursor-pointer"
                                  >
                                    Cancelar
                                  </button>
                                  <button
                                    type="button"
                                    disabled={procesandoCobro}
                                    onClick={() => handleConfirmarCobro(sesion.id)}
                                    className="flex items-center gap-1 px-3 py-1 bg-[#A8532F] hover:bg-[#914524] text-white rounded-lg text-[11px] font-bold cursor-pointer disabled:opacity-50"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>{procesandoCobro ? 'Procesando...' : 'Confirmar Cobro'}</span>
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                  </div>
                );
              })
            )}
          </div>
        </div>

      </div>

      {/* MODAL DE LIQUIDACIÓN CON SELECCIÓN INDIVIDUAL Y ADJUNTO DE COMPROBANTE */}
      {modalLiquidacionAbierto && profesionalALiquidar && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white border border-[#E8E3DA] rounded-3xl p-6 sm:p-7 max-w-xl w-full shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            
            <div className="flex items-center justify-between pb-3 border-b border-[#F0EBE3]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#223D30] text-white flex items-center justify-center">
                  <Receipt className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#1E2923]">
                    Liquidación de Honorarios (En el día o Viernes)
                  </h3>
                  <p className="text-[11px] text-[#6F7D74]">
                    Profesional: <strong className="text-[#1E2923]">{profesionalALiquidar.nombre}</strong>
                  </p>
                </div>
              </div>
              <button
                onClick={() => setModalLiquidacionAbierto(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 hover:bg-[#F7F5F0] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {liquidacionExito ? (
              <div className="p-6 bg-[#EAF5EF] border border-[#BCE1CC] rounded-2xl text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-[#1E5C38] mx-auto" />
                <h4 className="text-sm font-bold text-[#1E5C38]">¡Liquidación asentada con éxito!</h4>
                <p className="text-xs text-[#2E8B57]">
                  El egreso de ${netoTransferir.toLocaleString('es-AR')} fue registrado en Gastos Operativos y {comprobanteAdjunto ? 'el comprobante ya está disponible en el panel del profesional.' : `descontado de ${cuentaLiquidacionSalida}.`}
                </p>
              </div>
            ) : (
              <div className="space-y-4 text-xs">
                
                {/* LISTA DESGLOSADA CON CHECKBOX */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between flex-wrap gap-1">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#3C4A42]">
                      Tildá los pacientes a liquidar ({sesionesElegidasParaLiquidar.length} de {sesionesDisponiblesEnModal.length})
                    </span>
                    <div className="flex items-center gap-2 text-[10px] font-bold">
                      <button
                        type="button"
                        onClick={() => setSesionesSeleccionadasLiquidacion(sesionesDisponiblesEnModal.map(s => s.id))}
                        className="text-[#223D30] hover:underline cursor-pointer"
                      >
                        Tildar todos
                      </button>
                      <span className="text-zinc-300">|</span>
                      <button
                        type="button"
                        onClick={() => setSesionesSeleccionadasLiquidacion([])}
                        className="text-[#A8532F] hover:underline cursor-pointer"
                      >
                        Destildar todos
                      </button>
                    </div>
                  </div>

                  <div className="max-h-48 overflow-y-auto border border-[#DDD6CC] rounded-2xl divide-y divide-[#EFECE6] bg-[#FCFBF9]">
                    {sesionesDisponiblesEnModal.map((s) => {
                      const estaTildada = sesionesSeleccionadasLiquidacion.includes(s.id);
                      const parteProf = Math.round((s.importe || 0) * 0.6);

                      return (
                        <label
                          key={s.id}
                          className={`p-2.5 flex items-center justify-between gap-2.5 text-[11px] cursor-pointer transition-colors ${
                            estaTildada ? 'bg-white' : 'opacity-55 bg-[#F7F5F0]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={estaTildada}
                              onChange={() => toggleSeleccionSesionLiquidacion(s.id)}
                              className="w-4 h-4 rounded text-[#223D30] focus:ring-0 cursor-pointer shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-[#1E2923] truncate">
                                  {s.pacienteNombre}
                                </span>
                                <span className="text-[9px] px-1.5 py-0.2 rounded bg-[#EFECE6] text-[#4A554E] font-semibold shrink-0">
                                  {s.modalidad}
                                </span>
                              </div>
                              <span className="text-[10px] text-[#6F7D74] font-mono block">
                                {s.fecha} · Ingresó en <strong className="text-[#1E2923] font-sans">{s.cuentaDestino || 'Caja'}</strong>
                              </span>
                            </div>
                          </div>

                          <div className="text-right shrink-0 font-mono">
                            <span className="text-[#6F7D74] block text-[10px]">
                              Cobrado: ${(s.importe || 0).toLocaleString('es-AR')}
                            </span>
                            <span className="font-bold text-[#223D30]">
                              Prof (60%): ${parteProf.toLocaleString('es-AR')}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Desglose de Cálculo Total */}
                <div className="bg-[#FAF8F5] border border-[#DDD6CC] rounded-2xl p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[#6F7D74]">Total Recaudado (Sesiones tildadas):</span>
                    <span className="font-mono font-bold text-[#1E2923]">$ {totalRecaudadoParaLiquidar.toLocaleString('es-AR')}</span>
                  </div>

                  <div className="flex items-center justify-between text-amber-800">
                    <span>Retención Centro CIAP (40%):</span>
                    <span className="font-mono font-bold">$ {retencionCiap.toLocaleString('es-AR')}</span>
                  </div>

                  <div className="pt-2 border-t border-[#DDD6CC] flex items-center justify-between text-sm">
                    <span className="font-bold text-[#1E2923]">Neto a Entregar / Transferir (60%):</span>
                    <span className="font-mono font-bold text-[#223D30] text-base">
                      $ {netoTransferir.toLocaleString('es-AR')}
                    </span>
                  </div>
                </div>

                {/* Cuenta y Referencia */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold uppercase text-[#3C4A42] mb-1">
                      Cuenta desde donde sale el dinero
                    </label>
                    <select
                      value={cuentaLiquidacionSalida}
                      onChange={(e) => setCuentaLiquidacionSalida(e.target.value as CuentaDestino)}
                      className="w-full px-3 py-2 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs font-semibold cursor-pointer"
                    >
                      <option value="Efectivo">Efectivo (Caja Física)</option>
                      <option value="Santander">Banco Santander</option>
                      <option value="Banco Ciudad">Banco Ciudad</option>
                      <option value="Mercado Pago">Mercado Pago</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase text-[#3C4A42] mb-1">
                      N° Transferencia / Referencia
                    </label>
                    <input
                      type="text"
                      value={comprobanteLiquidacion}
                      onChange={(e) => setComprobanteLiquidacion(e.target.value)}
                      placeholder="Ej: Transf. 984512"
                      className="w-full px-3 py-2 bg-[#FAF8F5] border border-[#DDD6CC] rounded-xl text-xs"
                    />
                  </div>
                </div>

                {/* ADJUNTAR COMPROBANTE PARA EL PROFESIONAL */}
                <div className="p-3.5 bg-[#FAF8F5] border border-dashed border-[#C9C1B4] rounded-2xl space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-[#1E2923] flex items-center gap-1.5">
                      <Paperclip className="w-3.5 h-3.5 text-[#A8532F]" />
                      Adjuntar Comprobante (lo verá el profesional)
                    </span>
                    <span className="text-[10px] text-[#6F7D74]">Imagen o PDF</span>
                  </div>

                  {!comprobanteAdjunto ? (
                    <label className="flex items-center justify-center gap-2 py-2.5 px-3 bg-white hover:bg-[#F2EFE9] border border-[#DDD6CC] rounded-xl text-xs font-semibold text-[#223D30] cursor-pointer transition-colors">
                      <Upload className="w-4 h-4 text-[#A8532F]" />
                      <span>Elegir foto / captura o PDF</span>
                      <input
                        type="file"
                        accept="image/*,application/pdf"
                        onChange={handleSeleccionarArchivoComprobante}
                        className="hidden"
                      />
                    </label>
                  ) : (
                    <div className="flex items-center justify-between gap-2 bg-[#EAF5EF] border border-[#BCE1CC] px-3 py-2 rounded-xl">
                      <div className="flex items-center gap-2 min-w-0">
                        <CheckCircle2 className="w-4 h-4 text-[#2E8B57] shrink-0" />
                        <span className="text-xs font-semibold text-[#1E5C38] truncate">
                          {comprobanteAdjunto.nombre}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setComprobanteAdjunto(null)}
                        className="text-[11px] font-bold text-rose-700 hover:underline shrink-0 cursor-pointer"
                      >
                        Quitar
                      </button>
                    </div>
                  )}

                  {errorAdjunto && (
                    <p className="text-[11px] text-rose-700 font-semibold">{errorAdjunto}</p>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#F0EBE3]">
                  <button
                    type="button"
                    onClick={() => setModalLiquidacionAbierto(false)}
                    className="px-3.5 py-2 text-[#4A554E] hover:text-[#1E2923] text-xs font-semibold cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={procesandoLiquidacion || sesionesElegidasParaLiquidar.length === 0}
                    onClick={handleEjecutarLiquidacion}
                    className="flex items-center gap-1.5 px-4 py-2 bg-[#223D30] hover:bg-[#182C22] text-white rounded-xl text-xs font-bold transition-all disabled:opacity-40 cursor-pointer shadow-xs"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>
                      {procesandoLiquidacion 
                        ? 'Asentando...' 
                        : `Liquidar ${sesionesElegidasParaLiquidar.length} ${sesionesElegidasParaLiquidar.length === 1 ? 'sesión' : 'sesiones'} ($${netoTransferir.toLocaleString('es-AR')})`}
                    </span>
                  </button>
                </div>

              </div>
            )}

          </div>
        </div>
      )}

    </div>
  );
}