window.GRUPOS_DEMO = {
  "alcance": "concept",
  "razonSocial": "E BALONGA SACIFI",
  "pedido": "2 sim, 3 matrimoniales, 20 twin —1 free—, 4 triples",
  "pedidoCompleto": "Cliente: Grupo Ejemplo Austral\nEmpresa: concept\nEntrada: 2026-04-10\nSalida: 2026-04-14\nSeña: 2026-03-01\nSaldo: 2026-04-01\nRooming: 2026-03-25\n2 sim, 3 matrimoniales, 20 twin —1 free—, 4 triples",
  "notaPasajeros": "Grupo y pasajeros de ejemplo (apellido Ejemplo, documento EJ-00xx). El caso real de Biogreen todavía no está.",
  "fechas": {
    "entrada": "2026-04-10",
    "salida": "2026-04-14",
    "sena": "2026-03-01",
    "saldo": "2026-04-01",
    "rooming": "2026-03-25",
    "hoy": "2026-03-20"
  },
  "biogreen": {
    "etiqueta": "Caso real anonimizado. Los pasajeros son Pasajero NNN, no las personas del rooming original. No es un alta en CQR.",
    "bloqueo": {
      "numero": "4309734",
      "hotel": "RH Concept",
      "razonSocial": "E BALONGA SACIFI",
      "base": "rochecon",
      "evento": "Sinergia 2026",
      "empresa": "20667 BIORIGEN S.A.",
      "entrada": "2026-10-24",
      "salida": "2026-10-25",
      "noches": 1,
      "tarifa": "ZZCS2",
      "precioUsd": 50,
      "totalUsd": 1700,
      "totalConIvaUsd": 2057,
      "vtoReserva": "2026-09-10",
      "habitaciones": [
        {
          "tiphab": "01",
          "descripcion": "Standard Matrimonial",
          "cantidad": 12
        },
        {
          "tiphab": "02",
          "descripcion": "Standard Twin",
          "cantidad": 15
        },
        {
          "tiphab": "04",
          "descripcion": "Superior",
          "cantidad": 7
        }
      ]
    },
    "reserva": {
      "numero": "4309860",
      "grupo": "4309734",
      "pax": 69,
      "habitaciones": [
        {
          "tiphab": "01",
          "descripcion": "Standard Matrimonial",
          "cantidad": 11,
          "pax": 22
        },
        {
          "tiphab": "02",
          "descripcion": "Standard Twin",
          "cantidad": 15,
          "pax": 30
        },
        {
          "tiphab": "03",
          "descripcion": "Standard Triple",
          "cantidad": 1,
          "pax": 3
        },
        {
          "tiphab": "04",
          "descripcion": "Superior",
          "cantidad": 7,
          "pax": 14
        }
      ]
    },
    "cambio": "El bloqueo tenía 12 matrimoniales. En la reserva una pasó a triple (03): quedan 11×01, 15×02, 1×03 y 7×04.",
    "plazos": [
      {
        "nombre": "Vencimiento de reserva",
        "fecha": "2026-09-10",
        "estado": "vencido",
        "nota": "Figura en la ficha. Solo aviso: no se cancela nada desde acá."
      },
      {
        "nombre": "Seña",
        "fecha": null,
        "estado": "sin_fecha",
        "nota": "El monto de la seña es USD 2.057. La fecha límite no está en el material."
      },
      {
        "nombre": "Saldo",
        "fecha": null,
        "estado": "sin_fecha",
        "nota": "No figura una fecha de saldo."
      },
      {
        "nombre": "Rooming",
        "fecha": null,
        "estado": "sin_fecha",
        "nota": "No figura una fecha límite de rooming."
      }
    ],
    "revision": [
      {
        "campo": "reparto_doble",
        "detalle": "Doble puede ser 01, 02 o 04. Se usó el reparto de la reserva, no se dedujo del rooming. Hay que revisarlo."
      },
      {
        "campo": "corte_nombre",
        "detalle": "El corte apellido/nombre es una propuesta. En el archivo anonimizado «Pasajero NNN» queda PASAJERO / NNN. En un rooming real hay que revisarlo (apellidos adelante, typos)."
      },
      {
        "campo": "observaciones",
        "detalle": "Observaciones (ARMAR, DOBLE, TWIN, TRIPLE) copian el patrón del archivo del hotel. El significado no está confirmado."
      }
    ],
    "alertas": [
      {
        "campo": "restriccion_alimentaria",
        "detalle": "RHCO-06 · Pasajero 012: Restricción alimentaria (anonimizada). No va en el archivo de importación."
      },
      {
        "campo": "restriccion_alimentaria",
        "detalle": "RHCO-15 · Pasajero 031: Restricción alimentaria (anonimizada). No va en el archivo de importación."
      },
      {
        "campo": "restriccion_alimentaria",
        "detalle": "RHCO-25 · Pasajero 051: Restricción alimentaria (anonimizada). No va en el archivo de importación."
      },
      {
        "campo": "restriccion_alimentaria",
        "detalle": "RHCO-28 · Pasajero 056: Restricción alimentaria (anonimizada). No va en el archivo de importación."
      },
      {
        "campo": "restriccion_alimentaria",
        "detalle": "RHCO-33 · Pasajero 066: Restricción alimentaria (anonimizada). No va en el archivo de importación."
      }
    ],
    "preguntas": 69,
    "coincide": true,
    "diferencias": [],
    "muestra": [
      {
        "Apellido": "PASAJERO",
        "Nombre": "001",
        "Tipdoc": "DN",
        "Documento": "",
        "Sexo": "",
        "Nacimiento": "",
        "Estadocivil": "",
        "FechaIngreso": "2026-10-24",
        "FechaSalida": "2026-10-25",
        "TipoHab": "01",
        "Observaciones": "ARMAR"
      },
      {
        "Apellido": "PASAJERO",
        "Nombre": "002",
        "Tipdoc": "DN",
        "Documento": "",
        "Sexo": "",
        "Nacimiento": "",
        "Estadocivil": "",
        "FechaIngreso": "2026-10-24",
        "FechaSalida": "2026-10-25",
        "TipoHab": "01",
        "Observaciones": "TWIN"
      },
      {
        "Apellido": "PASAJERO",
        "Nombre": "003",
        "Tipdoc": "DN",
        "Documento": "",
        "Sexo": "",
        "Nacimiento": "",
        "Estadocivil": "",
        "FechaIngreso": "2026-10-24",
        "FechaSalida": "2026-10-25",
        "TipoHab": "01",
        "Observaciones": "ARMAR"
      },
      {
        "Apellido": "PASAJERO",
        "Nombre": "004",
        "Tipdoc": "DN",
        "Documento": "",
        "Sexo": "",
        "Nacimiento": "",
        "Estadocivil": "",
        "FechaIngreso": "2026-10-24",
        "FechaSalida": "2026-10-25",
        "TipoHab": "01",
        "Observaciones": "TWIN"
      }
    ],
    "totales": {
      "pasajeros": 69,
      "separadores": 34
    }
  },
  "hoteles": [
    {
      "slug": "concept",
      "hotel": "RH Concept",
      "base": "rochecon",
      "codigoHotel": "CONCEP",
      "codigoHotelConfirmado": true,
      "notaHotel": null,
      "tarifaFree": "COM2",
      "notaTarifaFree": "Propuesta de tarifa free: COM2 COMPLIMENTARY. El código 001 no existe en esta base. También pueden existir HOUSE USE y TARIFA CANJE. El hotel tiene que confirmar cuál usan para grupos. Otras tipo F: CAN1 TARIFA CANJE; HU HOUSE USE.",
      "tipos": [
        {
          "tiphab": "01",
          "codnom": "S1M",
          "descripcion": "Standard Matrimonial",
          "canpax": 2,
          "limpax": 2,
          "cama1p": 0,
          "cama2p": 0
        },
        {
          "tiphab": "02",
          "codnom": "S2T",
          "descripcion": "Standard Twin",
          "canpax": 2,
          "limpax": 2,
          "cama1p": 0,
          "cama2p": 0
        },
        {
          "tiphab": "03",
          "codnom": "S3T",
          "descripcion": "Standard Triple",
          "canpax": 3,
          "limpax": 3,
          "cama1p": 0,
          "cama2p": 0
        },
        {
          "tiphab": "04",
          "codnom": "D1M",
          "descripcion": "Superior",
          "canpax": 2,
          "limpax": 2,
          "cama1p": 0,
          "cama2p": 0
        }
      ],
      "categorias": [
        {
          "codigo": "SM",
          "descripcion": "Standard Matrimonial"
        },
        {
          "codigo": "SP",
          "descripcion": "Superior"
        },
        {
          "codigo": "ST",
          "descripcion": "Standard Triple"
        },
        {
          "codigo": "SW",
          "descripcion": "Standard Twin"
        }
      ],
      "tarifas": [
        {
          "codigo": "AESPEC",
          "descripcion": "AMICHI ESPECIAL 109161",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BB-FLE",
          "descripcion": "BB-FLEX",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BB1",
          "descripcion": "BED AND BREAKFAST TARIFA PESOS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BB1CT",
          "descripcion": "BB ARS CTA CTE",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BB1PD",
          "descripcion": "BB ARS PAD",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BB2",
          "descripcion": "BED AND BREAKFAST TARIFA DOLARES",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BB2PD",
          "descripcion": "BB USD PAD",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BBENRO",
          "descripcion": "Con Desayuno y No Reembolsable – Extranjeros",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BBNRFO",
          "descripcion": "Con Desayuno y No Reembolsable",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BLQ SU",
          "descripcion": "BLQ SUIZO",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BQB",
          "descripcion": "BQB ALTA Y BAJA",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BQB N",
          "descripcion": "BQB NUEVA ALTA",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "BSAS1",
          "descripcion": "BS AS 2020 2021 $",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "CAN1",
          "descripcion": "TARIFA CANJE",
          "tiptar": "F",
          "clase": "canje",
          "free": true
        },
        {
          "codigo": "COM2",
          "descripcion": "COMPLIMENTARY",
          "tiptar": "F",
          "clase": "complimentary",
          "free": true
        },
        {
          "codigo": "COR 24",
          "descripcion": "CORPORATIVA 2024",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "COR 25",
          "descripcion": "CORPORATIVA 2025",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "COR 94",
          "descripcion": "CORPO (94427)",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "COR2",
          "descripcion": "CORPORATIVA 2020 U$S",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "CORPO",
          "descripcion": "CORPORATIVA 2023",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "CORPO2",
          "descripcion": "CORPO 2",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "COTO",
          "descripcion": "COTO CORPORATIVO",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "CRE 24",
          "descripcion": "CREDITRAVEL 2024",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "CREDI",
          "descripcion": "CREDICOOP",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "DESFRO",
          "descripcion": "DESPE - FLAT FLEX RO ARS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "DESNRB",
          "descripcion": "DESPE - FLAT NRF BB ARS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "EBE1",
          "descripcion": "BOX ENCANTO (1 NT)",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "EBM2",
          "descripcion": "BLOOM 2020",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ECR2",
          "descripcion": "CREDITRAVEL NR",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "EGOB1",
          "descripcion": "GOBCOVID19",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "EPOL2",
          "descripcion": "BA AS POLITOURS",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "EQU2",
          "descripcion": "QUALITY BANCOBRAS",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "EQUH2",
          "descripcion": "QUALITY HTL URBANO",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "EQUM2",
          "descripcion": "QUALITY MASTEROP",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "EVE 6",
          "descripcion": "EVECON IVA 6",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "EVE NR",
          "descripcion": "EVECON IVA 6 NO RESIDENTES",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "F2022",
          "descripcion": "Fieldocre 2022 $",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "FCP",
          "descripcion": "FIELDCORE CENTRAL PUERTO",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "FCP25",
          "descripcion": "FIELDCORE CENTRAL PUERTO 25",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "FFBB",
          "descripcion": "FLAT FLEX BB (13676)",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "Flat $",
          "descripcion": "Flat ARS Despegar",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "FLAT A",
          "descripcion": "FLAT NRF BB",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "Flat D",
          "descripcion": "Flat USD Travel",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "FLAT N",
          "descripcion": "FLAT FLEX RO",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "FNR",
          "descripcion": "FLAT NO RESIDENTES",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "FNRBB",
          "descripcion": "FLAT NRF BB",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "FREEWA",
          "descripcion": "Con Desayuno y Reembolsable - FREEWAY",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "FURLON",
          "descripcion": "FURLONG",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "GTABB1",
          "descripcion": "GTA Arg BB",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "GTARO1",
          "descripcion": "Gta Arg RO",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "HU",
          "descripcion": "HOUSE USE",
          "tiptar": "F",
          "clase": "house_use",
          "free": true
        },
        {
          "codigo": "INTERV",
          "descripcion": "INTERVAL",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "INVAP",
          "descripcion": "INVAP 5",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "IPRF",
          "descripcion": "Ip Rooms Flex",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "KUALIT",
          "descripcion": "[P] Kuality Cocha - Sin desayuno y Flexible",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "LASTM",
          "descripcion": "Last Minute",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "MFBB",
          "descripcion": "Motor FLEX BB",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "MFRO",
          "descripcion": "Motor FLEX RO",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "MIN2",
          "descripcion": "MINORISTAS BSAS U$S",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "MNFRBB",
          "descripcion": "Motor NRF BB",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "MNRFRO",
          "descripcion": "Motor NRF RO",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NB1",
          "descripcion": "NR BB TARIFA PESOS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NB2",
          "descripcion": "NR BB TARIFA DOLARES",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NCOR",
          "descripcion": "N CORPO",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NCORPO",
          "descripcion": "NUEVA CORPORATIVA",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NCOT",
          "descripcion": "N COTO",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NCREDI",
          "descripcion": "N CREDICOOP",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NOTR",
          "descripcion": "Not Refundable",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NR1",
          "descripcion": "NR RO TARIFA PESOS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NR1BC",
          "descripcion": "NR ARS BB CTA CTE",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NR1BP",
          "descripcion": "NR ARS BB PD",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NR1RC",
          "descripcion": "NR ARS RO CTA CTE",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NR1RP",
          "descripcion": "NR ARS RO PD",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NR2",
          "descripcion": "NR RO TARIFA DOLARES",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NR2BP",
          "descripcion": "NR USD BB PD",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NR2RP",
          "descripcion": "NR USD RO PD",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NRBBF",
          "descripcion": "FLAT NRF BB (105967)",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NREBBO",
          "descripcion": "Con Desayuno y No Reembolsable – Extranjeros",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NSAN",
          "descripcion": "N SANCOR",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NTEL",
          "descripcion": "N TELECOM",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "NTELEC",
          "descripcion": "NUEVA TELECOM",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OBLOQ",
          "descripcion": "BLOQUEO AÉREO CVC",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OCBBF",
          "descripcion": "[P] Tarifas Corporativas BB- FLEX",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OCBBFA",
          "descripcion": "[P] Tarifas Corporativas BB- FLEX ARS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OCDNRE",
          "descripcion": "Con Desayuno y no Reembolsable -Extranjeros-",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OCVC",
          "descripcion": "CVC CON DESAYUNO REEMBOLSABLE",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OCVCF",
          "descripcion": "CVC FLEX BB",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ODNRA",
          "descripcion": "Con Desayuno - No reembolsable - Pax ARS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ODNRE",
          "descripcion": "Con Desayuno - No reembolsable - Extranjeros",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ODR1",
          "descripcion": "CON DESAYUNO Y REEMBOLSABLE PAX ARS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ODR2",
          "descripcion": "DESAYUNO Y REEMBOLSABLE EXTRANJEROS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ODRA",
          "descripcion": "Con desayuno - Rembolsable - Pax ARS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ODRE",
          "descripcion": "Con Desayuno - Reembolsable – Extranjeros",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OFREEW",
          "descripcion": "FREEWAY",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OP NR",
          "descripcion": "OPERADOR NO RESIDENTES 2024",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OP R",
          "descripcion": "OPERADOR RESIDENTE 2024",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OPDF",
          "descripcion": "[P] Paquete con Desayuno - Flexible",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OPDFE",
          "descripcion": "(P) Paquete con Desayuno - Flexible",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OPDNR",
          "descripcion": "Omnobees Paquete con Desayuno - No reembolsable",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OPDNRE",
          "descripcion": "(P) Paquete con Desayuno - NRF",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OPE2",
          "descripcion": "OPE 1 D1 IVA 1",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OPEB2",
          "descripcion": "OPE 1 D1 IVA 1 BNA",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ORONRE",
          "descripcion": "Sin desayuno - NRF - Extranjeros",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "OZBNRE",
          "descripcion": "(P) ZARPO Paquete BB NRF",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "RK1",
          "descripcion": "RACK",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "RK2",
          "descripcion": "RACK",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "RO1",
          "descripcion": "ROOM ONLY TARIFA PESOS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "RO1CT",
          "descripcion": "RO ARS CTA CTE",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "RO1PD",
          "descripcion": "RO ARS PD",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "RO2",
          "descripcion": "ROOM ONLY TARIFA DOLARES",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "RO2PD",
          "descripcion": "RO USD PD",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ROENFO",
          "descripcion": "Sin Desayuno y No Reembolsable – Extranjeros",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ROFF",
          "descripcion": "FLAT FLEX RO (105968)",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "RORFO",
          "descripcion": "Sin Desayuno y Reembolsable",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "RTEL",
          "descripcion": "RECTIFICACION TELECOM",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "SABRE",
          "descripcion": "SABRE",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "SANCOR",
          "descripcion": "SANCOR 2025",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "SBR CO",
          "descripcion": "SABRE CORPO",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "TEL 24",
          "descripcion": "TELECOM CORPO 2024",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "TEL M",
          "descripcion": "TELECOM MARZO A DICIEMBRE",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "TEL23",
          "descripcion": "TELECOM 23",
          "tiptar": "N",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "TF1",
          "descripcion": "FLAT CIERRES TARIFA PESOS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "TF2",
          "descripcion": "FLAT CIERRES TARIFA DOLARES",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZARPO",
          "descripcion": "[P] ZARPO Paquete BB NRF",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZ NR2",
          "descripcion": "ZZ NR2",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZCC1",
          "descripcion": "ZZ CC",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZCC2",
          "descripcion": "ZZ CC",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZCC61",
          "descripcion": "ZZ CC 6",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZCC62",
          "descripcion": "ZZ CC 6",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZCCB2",
          "descripcion": "ZZ CC BNA",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZCCME",
          "descripcion": "ZZ CC2 MEP",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZCS1",
          "descripcion": "ZZ CS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZCS2",
          "descripcion": "ZZ CS",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        },
        {
          "codigo": "ZZCSME",
          "descripcion": "ZZ CS2 MEP",
          "tiptar": "M",
          "clase": "otra",
          "free": false
        }
      ],
      "mapeo": [
        {
          "tipo": "sim",
          "estado": "sin_candidato",
          "tiphab": null,
          "descripcion": null,
          "canpax": null,
          "limpax": null,
          "pregunta": "En RH Concept no hay un TIPHAB para \"sim\" según el nombre, CANPAX o las camas. ¿Qué tipo de HTTTHA corresponde? No se asigna uno parecido.",
          "candidatos": []
        },
        {
          "tipo": "matrimonial",
          "estado": "unico",
          "tiphab": "01",
          "descripcion": "Standard Matrimonial",
          "canpax": 2,
          "limpax": 2,
          "pregunta": null,
          "candidatos": [
            {
              "tiphab": "01",
              "descripcion": "Standard Matrimonial",
              "canpax": 2,
              "limpax": 2,
              "cama1p": 0,
              "cama2p": 0
            }
          ]
        },
        {
          "tipo": "twin",
          "estado": "unico",
          "tiphab": "02",
          "descripcion": "Standard Twin",
          "canpax": 2,
          "limpax": 2,
          "pregunta": null,
          "candidatos": [
            {
              "tiphab": "02",
              "descripcion": "Standard Twin",
              "canpax": 2,
              "limpax": 2,
              "cama1p": 0,
              "cama2p": 0
            }
          ]
        },
        {
          "tipo": "triple",
          "estado": "unico",
          "tiphab": "03",
          "descripcion": "Standard Triple",
          "canpax": 3,
          "limpax": 3,
          "pregunta": null,
          "candidatos": [
            {
              "tiphab": "03",
              "descripcion": "Standard Triple",
              "canpax": 3,
              "limpax": 3,
              "cama1p": 0,
              "cama2p": 0
            }
          ]
        }
      ],
      "bloqueo": [
        {
          "NROBLO": "",
          "NROREG": "",
          "TIPREG": "",
          "FCHDSD": "2026-04-10",
          "FCHHST": "2026-04-14",
          "TIPHAB": "01",
          "CANTHA": "3",
          "FCHREG": "",
          "OBSERV": "Propuesta, no es un alta en CQR. 3 Standard Matrimonial (01). Sin free en esta línea. Grupo: Grupo Ejemplo Austral.",
          "IDHOTEL": "CONCEP"
        },
        {
          "NROBLO": "",
          "NROREG": "",
          "TIPREG": "",
          "FCHDSD": "2026-04-10",
          "FCHHST": "2026-04-14",
          "TIPHAB": "02",
          "CANTHA": "20",
          "FCHREG": "",
          "OBSERV": "Propuesta, no es un alta en CQR. 20 Standard Twin (02). 1 con tarifa free COM2, a confirmar por el hotel. Grupo: Grupo Ejemplo Austral.",
          "IDHOTEL": "CONCEP"
        },
        {
          "NROBLO": "",
          "NROREG": "",
          "TIPREG": "",
          "FCHDSD": "2026-04-10",
          "FCHHST": "2026-04-14",
          "TIPHAB": "03",
          "CANTHA": "4",
          "FCHREG": "",
          "OBSERV": "Propuesta, no es un alta en CQR. 4 Standard Triple (03). Sin free en esta línea. Grupo: Grupo Ejemplo Austral.",
          "IDHOTEL": "CONCEP"
        }
      ]
    }
  ]
};
