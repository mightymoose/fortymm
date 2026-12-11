//! The core as a Python module (`import fortymm_core`), for the api.
//!
//! Bytes cross as `bytes`. Bytes of the wrong form raise `ValueError` saying why.

use std::collections::HashMap;

use pyo3::exceptions::{PyOverflowError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyBytes, PyDict};

pyo3::create_exception!(
    fortymm_core,
    DamagedParcel,
    PyValueError,
    "Bytes that are not a parcel. The parcel is rejected whole."
);

/// The `fortymm_core` module.
#[pymodule]
mod fortymm_core {
    use super::*;

    fn invalid(error: impl ToString) -> PyErr {
        PyValueError::new_err(error.to_string())
    }

    /// A greeting, to prove the core builds into the api.
    #[pyfunction]
    fn hello_world() -> &'static str {
        fmm::hello_world()
    }

    /// The 33-byte compressed form of an uncompressed (65-byte) SEC1 public key.
    #[pyfunction]
    fn compress_public_key<'py>(
        py: Python<'py>,
        uncompressed: &[u8],
    ) -> PyResult<Bound<'py, PyBytes>> {
        let key = fmm::PublicKey::from_sec1_uncompressed(uncompressed).map_err(invalid)?;
        Ok(PyBytes::new(py, key.as_bytes()))
    }

    /// The account id of a 33-byte compressed public key.
    #[pyfunction]
    fn account_id<'py>(py: Python<'py>, public_key: &[u8]) -> PyResult<Bound<'py, PyBytes>> {
        let key = fmm::PublicKey::from_sec1_compressed(public_key).map_err(invalid)?;
        Ok(PyBytes::new(py, key.account_id().as_bytes()))
    }

    /// The own player id of a 33-byte compressed public key.
    #[pyfunction]
    fn own_player_id<'py>(py: Python<'py>, public_key: &[u8]) -> PyResult<Bound<'py, PyBytes>> {
        let key = fmm::PublicKey::from_sec1_compressed(public_key).map_err(invalid)?;
        Ok(PyBytes::new(py, key.own_player_id().as_bytes()))
    }

    /// The generated username of a 32-byte player id, with a suffix of `suffix_length`
    /// characters (4 to 16).
    #[pyfunction]
    fn username(player_id: &[u8], suffix_length: usize) -> PyResult<String> {
        let id: [u8; 32] = player_id
            .try_into()
            .map_err(|_| invalid("a player id is 32 bytes"))?;
        fmm::PlayerId::from_bytes(id)
            .username(suffix_length)
            .map_err(invalid)
    }

    /// The 32-byte record id of any bytes, whether or not they decode as a record body.
    #[pyfunction]
    fn record_id<'py>(py: Python<'py>, body: &[u8]) -> Bound<'py, PyBytes> {
        PyBytes::new(py, fmm::record::id(body).as_bytes())
    }

    /// Whether `signature` (64 bytes, r then s) is a good signature of `body` by `public_key`
    /// (33 bytes, compressed). False for a key with no point, r or s out of range, or a high s.
    #[pyfunction]
    fn verify(public_key: &[u8], body: &[u8], signature: &[u8]) -> PyResult<bool> {
        let key = public_key
            .try_into()
            .map_err(|_| invalid("a public key is 33 bytes"))?;
        let signature = signature
            .try_into()
            .map_err(|_| invalid("a signature is 64 bytes"))?;
        Ok(fmm::signature::verify(key, body, signature))
    }

    /// The body of a `hello` record, for its signer to sign: `signer` the 33-byte compressed key,
    /// `environment` the environment number, `random` 8 bytes the caller drew, and `clock` the
    /// device's clock in milliseconds since the Unix epoch, or None to leave it out. The core
    /// draws nothing and signs nothing. Raises ValueError for a key that is not 33 bytes, does
    /// not start 0x02 or 0x03, or has no point on the curve; for a random value that is not 8
    /// bytes; and for an environment or clock outside 0 to 2^64 - 1.
    #[pyfunction]
    #[pyo3(signature = (signer, environment, random, clock = None))]
    fn hello_body<'py>(
        py: Python<'py>,
        signer: &[u8],
        environment: &Bound<'py, PyAny>,
        random: &[u8],
        clock: Option<&Bound<'py, PyAny>>,
    ) -> PyResult<Bound<'py, PyBytes>> {
        let random = random
            .try_into()
            .map_err(|_| invalid("a random value is 8 bytes"))?;
        let clock = clock
            .map(|clock| number(clock, "a clock reading"))
            .transpose()?
            .map(fmm::record::ClockReading::from_unix_millis);
        let body = fmm::record::hello(
            signer,
            fmm::record::Environment(number(environment, "an environment")?),
            random,
            clock,
        )
        .map_err(invalid)?;
        Ok(PyBytes::new(py, &body))
    }

    // ---------------------------------------------------------------------------------------------
    // What a stored match shows (core/src/terms.rs, `terms::shown`).

    /// A match's terms, as it is shown: `best_of` 1, 3, 5 or 7, and whether it is `rated`.
    #[pyclass(frozen, get_all)]
    struct MatchTerms {
        best_of: u64,
        rated: bool,
    }

    /// What a match record shows: `sides`, its two sides, each a list of 32-byte player ids (one
    /// may be empty), and `terms`, its terms or None when they cannot be shown (another version,
    /// damaged, or rated with an empty side).
    #[pyclass(frozen, get_all)]
    struct ShownMatch {
        sides: (Vec<Py<PyBytes>>, Vec<Py<PyBytes>>),
        terms: Option<Py<MatchTerms>>,
    }

    /// What the match record `body` shows. Raises ValueError for a body that does not decode
    /// strictly, or decodes as a record of another kind.
    #[pyfunction]
    fn read_match(py: Python<'_>, body: &[u8]) -> PyResult<ShownMatch> {
        let decoded = fmm::record::decode(body).map_err(invalid)?;
        let fmm::record::Content::Match { sides, terms } = decoded.content else {
            return Err(invalid("not a match"));
        };
        let shown = fmm::terms::shown(&sides, &terms)
            .map(|terms| {
                Py::new(
                    py,
                    MatchTerms {
                        best_of: terms.best_of.games(),
                        rated: terms.rated,
                    },
                )
            })
            .transpose()?;
        let players = |side: &[fmm::PlayerId]| -> Vec<Py<PyBytes>> {
            side.iter()
                .map(|player| PyBytes::new(py, player.as_bytes()).unbind())
                .collect()
        };
        Ok(ShownMatch {
            sides: (players(&sides[0]), players(&sides[1])),
            terms: shown,
        })
    }

    // ---------------------------------------------------------------------------------------------
    // The parcel's byte form (core/src/parcel.rs). A record crosses as the pair (body,
    // signature), neither of them read.

    #[pymodule_export]
    use super::DamagedParcel;

    /// The bytes of a parcel of `records`, each `(body, signature)`, in order, for
    /// `environment`. Raises ValueError for a signature that is not 64 bytes, a body that is not
    /// a map of the CBOR profile or is longer than 4,096 bytes, bodies that together come to more
    /// than 1 MiB, or a parcel that would be longer than 1 MiB, and OverflowError for an
    /// environment outside 0 to 2^64 - 1.
    #[pyfunction]
    fn pack<'py>(
        py: Python<'py>,
        environment: u64,
        records: Vec<(Vec<u8>, Vec<u8>)>,
    ) -> PyResult<Bound<'py, PyBytes>> {
        let records = records
            .into_iter()
            .map(|(body, signature)| {
                Ok(fmm::parcel::Record {
                    body,
                    signature: signature
                        .try_into()
                        .map_err(|_| invalid("a signature is 64 bytes"))?,
                })
            })
            .collect::<PyResult<Vec<_>>>()?;
        let parcel = fmm::parcel::Parcel {
            environment,
            records,
        };
        Ok(PyBytes::new(
            py,
            &fmm::parcel::pack(&parcel).map_err(invalid)?,
        ))
    }

    /// A parcel as Python gets it: the environment and the records, each (body, signature).
    type Unpacked<'py> = (u64, Vec<(Bound<'py, PyBytes>, Bound<'py, PyBytes>)>);

    /// The environment and the records, each `(body, signature)`, in order, of a parcel's
    /// bytes. Raises DamagedParcel for bytes that are not a parcel.
    #[pyfunction]
    fn unpack<'py>(py: Python<'py>, parcel: &[u8]) -> PyResult<Unpacked<'py>> {
        let parcel = fmm::parcel::unpack(parcel)
            .map_err(|damaged| DamagedParcel::new_err(damaged.to_string()))?;
        let records = parcel
            .records
            .iter()
            .map(|record| {
                (
                    PyBytes::new(py, &record.body),
                    PyBytes::new(py, &record.signature),
                )
            })
            .collect();
        Ok((parcel.environment, records))
    }

    // ---------------------------------------------------------------------------------------------
    // The intake decision (core/src/intake.rs). Python builds `Item`s, each with a `Check`, and
    // `intake` gives the outcome for each, in order. Kinds and outcomes cross as the words the case
    // file core/vectors/intake.json uses.

    /// 32 bytes, or `ValueError` naming `what`.
    fn bytes32(bytes: &[u8], what: &str) -> PyResult<[u8; 32]> {
        bytes
            .try_into()
            .map_err(|_| invalid(format!("{what} is 32 bytes")))
    }

    /// A Python int from 0 to 2^64 - 1. Out of that range, as a negative number is, it raises
    /// `ValueError` rather than pyo3's `OverflowError`; not an int, `TypeError`.
    fn number(value: &Bound<'_, PyAny>, what: &str) -> PyResult<u64> {
        value.extract::<u64>().map_err(|error| {
            if error.is_instance_of::<PyOverflowError>(value.py()) {
                invalid(format!("{what} is out of range"))
            } else {
                error
            }
        })
    }

    fn kind(name: &str) -> PyResult<fmm::Kind> {
        Ok(match name {
            "score" => fmm::Kind::Score,
            "request" => fmm::Kind::Request,
            "grant" => fmm::Kind::Grant,
            "player" => fmm::Kind::Player,
            "other" => fmm::Kind::Other,
            "unknown" => fmm::Kind::Unknown,
            _ => return Err(invalid(format!("not a kind: {name}"))),
        })
    }

    fn outcome(outcome: fmm::Outcome) -> &'static str {
        match outcome {
            fmm::Outcome::Early => "early",
            fmm::Outcome::Retry => "retry",
            fmm::Outcome::Store => "store",
        }
    }

    /// The key that signed a record (33 bytes, compressed), and the 32-byte account it belongs to.
    #[pyclass(frozen)]
    struct Signer(fmm::Signer);

    #[pymethods]
    impl Signer {
        #[new]
        fn new(key: &[u8], account: &[u8]) -> PyResult<Self> {
            Ok(Signer(fmm::Signer {
                key: fmm::PublicKey::from_sec1_compressed(key).map_err(invalid)?,
                account: fmm::AccountId::from_bytes(bytes32(account, "an account")?),
            }))
        }

        /// The 33-byte key.
        #[getter]
        fn key<'py>(&self, py: Python<'py>) -> Bound<'py, PyBytes> {
            PyBytes::new(py, self.0.key.as_bytes())
        }

        /// The 32-byte account.
        #[getter]
        fn account<'py>(&self, py: Python<'py>) -> Bound<'py, PyBytes> {
            PyBytes::new(py, self.0.account.as_bytes())
        }
    }

    /// What came of decoding a record and checking its signature. A record that failed either has
    /// no kind and no named accounts; one that failed decoding may have no signer either.
    #[pyclass(frozen)]
    enum Check {
        /// Decoded, and its signature verified. `kind` is one of score, request, grant, player,
        /// other or unknown; `names` are the 32-byte accounts it names besides its signer's.
        Passed {
            kind: String,
            signer: Py<Signer>,
            names: Vec<Py<PyBytes>>,
        },
        /// Failed decoding. `signer` is None when it could not be read.
        FailedDecode { signer: Option<Py<Signer>> },
        /// Decoded, so its signer was read, but its signature did not verify.
        FailedSignature { signer: Py<Signer> },
    }

    /// The core's `Check` for `check`.
    fn checked(py: Python<'_>, check: &Check) -> PyResult<fmm::Check> {
        Ok(match check {
            Check::Passed {
                kind: name,
                signer,
                names,
            } => fmm::Check::Passed(fmm::Checked {
                kind: kind(name)?,
                signer: signer.get().0.clone(),
                names: names
                    .iter()
                    .map(|a| {
                        Ok(fmm::AccountId::from_bytes(bytes32(
                            a.as_bytes(py),
                            "an account",
                        )?))
                    })
                    .collect::<PyResult<_>>()?,
            }),
            Check::FailedDecode { signer } => {
                fmm::Check::FailedDecode(signer.as_ref().map(|s| s.get().0.clone()))
            }
            Check::FailedSignature { signer } => {
                fmm::Check::FailedSignature(signer.get().0.clone())
            }
        })
    }

    /// A record of a parcel: its 32-byte id, whether the ledger held it before the parcel, and
    /// its `Check`. Raises `ValueError` for an id or a named account that is not 32 bytes, or a
    /// kind it does not know.
    #[pyclass(frozen)]
    struct Item(fmm::Item);

    #[pymethods]
    impl Item {
        #[new]
        fn new(py: Python<'_>, id: &[u8], held: bool, check: PyRef<'_, Check>) -> PyResult<Self> {
            Ok(Item(fmm::Item {
                id: fmm::RecordId::from_bytes(bytes32(id, "a record id")?),
                held,
                check: checked(py, &check)?,
            }))
        }
    }

    /// The core's budget for `budget`: 33-byte keys to how many records each may still have
    /// stored (0 to 4,294,967,295).
    ///
    /// The pairs are copied out first: reading a number can run Python code (`__index__`), and
    /// that code may change the dict, which pyo3's dict iterator answers with a panic.
    fn budgets(budget: &Bound<'_, PyDict>) -> PyResult<HashMap<fmm::PublicKey, u32>> {
        let pairs: Vec<(Bound<'_, PyAny>, Bound<'_, PyAny>)> = budget.items().extract()?;
        pairs
            .into_iter()
            .map(|(key, left)| {
                let key = fmm::PublicKey::from_sec1_compressed(key.cast::<PyBytes>()?.as_bytes())
                    .map_err(invalid)?;
                let left = u32::try_from(number(&left, "a budget")?)
                    .map_err(|_| invalid("a budget is out of range"))?;
                Ok((key, left))
            })
            .collect()
    }

    // ---------------------------------------------------------------------------------------------
    // Checking one record (core/src/check.rs): its bytes and signature give its id and the `Check`
    // an `Item` takes.

    fn kind_name(kind: fmm::Kind) -> &'static str {
        match kind {
            fmm::Kind::Score => "score",
            fmm::Kind::Request => "request",
            fmm::Kind::Grant => "grant",
            fmm::Kind::Player => "player",
            fmm::Kind::Other => "other",
            fmm::Kind::Unknown => "unknown",
        }
    }

    /// The Python `Check` for the core's. Each variant is built by calling its class, as Python
    /// code does: `Py::new` on the enum gives a bare `Check`, which is no instance of
    /// `Check.Passed` or the others.
    fn check_object(py: Python<'_>, check: fmm::Check) -> PyResult<Py<Check>> {
        let class = py.get_type::<Check>();
        let signer = |signer: fmm::Signer| Py::new(py, Signer(signer));
        let built = match check {
            fmm::Check::Passed(checked) => {
                let names: Vec<Bound<'_, PyBytes>> = checked
                    .names
                    .iter()
                    .map(|account| PyBytes::new(py, account.as_bytes()))
                    .collect();
                class.getattr("Passed")?.call1((
                    kind_name(checked.kind),
                    signer(checked.signer)?,
                    names,
                ))?
            }
            fmm::Check::FailedDecode(read) => class
                .getattr("FailedDecode")?
                .call1((read.map(signer).transpose()?,))?,
            fmm::Check::FailedSignature(read) => {
                class.getattr("FailedSignature")?.call1((signer(read)?,))?
            }
        };
        Ok(built.cast_into::<Check>()?.unbind())
    }

    /// What came of checking one record: `id` its 32-byte record id, `check` the `Check` an
    /// `Item` takes, `failure` why it failed (for the server's log) or None when it passed, and
    /// `unresolved` the 32-byte players it names that `players` did not give an account for.
    /// Their accounts are not among the check's names, so they are not held back.
    /// `kind_number` is the body's kind number when it decodes strictly, whatever its
    /// environment or signature, or None.
    #[pyclass(frozen, get_all)]
    struct RecordCheck {
        id: Py<PyBytes>,
        check: Py<Check>,
        failure: Option<String>,
        unresolved: Vec<Py<PyBytes>>,
        kind_number: Option<u64>,
    }

    /// The core's map of players to accounts for `players`: 32-byte player ids to 32-byte
    /// accounts. The pairs are copied out first, as for a budget.
    fn player_accounts(
        players: &Bound<'_, PyDict>,
    ) -> PyResult<HashMap<fmm::PlayerId, fmm::AccountId>> {
        let pairs: Vec<(Bound<'_, PyAny>, Bound<'_, PyAny>)> = players.items().extract()?;
        pairs
            .into_iter()
            .map(|(player, account)| {
                Ok((
                    fmm::PlayerId::from_bytes(bytes32(
                        player.cast::<PyBytes>()?.as_bytes(),
                        "a player id",
                    )?),
                    fmm::AccountId::from_bytes(bytes32(
                        account.cast::<PyBytes>()?.as_bytes(),
                        "an account",
                    )?),
                ))
            })
            .collect()
    }

    /// Check one record (design section 7, intake steps 1 and 3): `body` its bytes, `signature`
    /// its 64 bytes (r then s), `environment` the server's environment number, and `players` the
    /// account of each player the server knows (32-byte ids to 32-byte accounts). For now each
    /// key is its own account. Raises ValueError for a signature that is not 64 bytes, an
    /// environment outside 0 to 2^64 - 1, or a player or account that is not 32 bytes; TypeError
    /// for a player or account that is not `bytes`, or an environment that is not an int (a bool
    /// is an int, so True is environment 1).
    #[pyfunction]
    fn check_record(
        py: Python<'_>,
        body: &[u8],
        signature: &[u8],
        environment: &Bound<'_, PyAny>,
        players: &Bound<'_, PyDict>,
    ) -> PyResult<RecordCheck> {
        let signature = signature
            .try_into()
            .map_err(|_| invalid("a signature is 64 bytes"))?;
        let environment = fmm::record::Environment(number(environment, "an environment")?);
        let report = fmm::check::check(body, signature, environment, &player_accounts(players)?);
        Ok(RecordCheck {
            id: PyBytes::new(py, report.id.as_bytes()).unbind(),
            check: check_object(py, report.check)?,
            failure: report.failure.map(|failure| failure.to_string()),
            unresolved: report
                .unresolved
                .iter()
                .map(|player| PyBytes::new(py, player.as_bytes()).unbind())
                .collect(),
            kind_number: report.kind_number,
        })
    }

    /// An epoch (0 to 18,446,744,073,709,551,615).
    fn epoch(value: &Bound<'_, PyAny>) -> PyResult<fmm::Epoch> {
        Ok(fmm::Epoch(number(value, "an epoch")?))
    }

    /// The outcome for each of `items`, in order: "early" (give the answer the ledger stored),
    /// "retry" (answer "retry later", store nothing) or "store" (spend one of its signer's budget
    /// and store it now). `budget` maps 33-byte keys to how many records each may still have
    /// stored; a key it leaves out has none left. `parcel_epoch` is the epoch the parcel carried,
    /// or None when it carried none.
    #[pyfunction]
    fn intake(
        items: Vec<PyRef<'_, Item>>,
        budget: &Bound<'_, PyDict>,
        parcel_epoch: Option<&Bound<'_, PyAny>>,
        server_epoch: &Bound<'_, PyAny>,
    ) -> PyResult<Vec<&'static str>> {
        let items: Vec<fmm::Item> = items.iter().map(|item| item.0.clone()).collect();
        let parcel_epoch = parcel_epoch.map(epoch).transpose()?;
        let outcomes = fmm::intake(
            &items,
            &budgets(budget)?,
            parcel_epoch,
            epoch(server_epoch)?,
        );
        Ok(outcomes.into_iter().map(outcome).collect())
    }
}
