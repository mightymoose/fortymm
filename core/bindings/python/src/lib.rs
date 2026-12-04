//! The core as a Python module (`import fortymm_core`), for the api.
//!
//! Bytes cross as `bytes`. Bytes of the wrong form raise `ValueError` saying why.

use std::collections::HashMap;

use pyo3::exceptions::{PyOverflowError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyBytes, PyDict};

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
