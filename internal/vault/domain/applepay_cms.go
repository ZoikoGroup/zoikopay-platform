package domain

import (
	"bytes"
	"crypto/sha256"
	"crypto/x509"
	_ "embed" // Apple Root CA - G3 is compiled in; no runtime I/O in domain.
	"encoding/asn1"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"time"
)

// ApplePayRootCAG3SHA256 is the SHA-256 fingerprint of Apple Root CA - G3
// (https://www.apple.com/certificateauthority/AppleRootCA-G3.cer), checked on 2026-12-22 against the
// macOS SystemRootCertificates keychain.
const ApplePayRootCAG3SHA256 = "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179"

// ApplePaySigningTimeTolerance is Apple's replay window for the CMS signing time.
const ApplePaySigningTimeTolerance = 5 * time.Minute

//go:embed apple_root_ca_g3.pem
var appleRootCAG3PEM []byte

var appleRootCAG3 = mustAppleRoot()

func mustAppleRoot() *x509.Certificate {
	block, _ := pem.Decode(appleRootCAG3PEM)
	if block == nil {
		panic("vault: embedded Apple Root CA - G3 is not PEM")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		panic("vault: embedded Apple Root CA - G3 unreadable: " + err.Error())
	}
	sum := sha256.Sum256(cert.Raw)
	if hex.EncodeToString(sum[:]) != ApplePayRootCAG3SHA256 {
		panic("vault: embedded Apple Root CA - G3 fingerprint mismatch")
	}
	return cert
}

var (
	oidAppleLeafMarker         = asn1.ObjectIdentifier{1, 2, 840, 113635, 100, 6, 29}
	oidAppleIntermediateMarker = asn1.ObjectIdentifier{1, 2, 840, 113635, 100, 6, 2, 14}
	oidCMSSignedData           = asn1.ObjectIdentifier{1, 2, 840, 113549, 1, 7, 2}
	oidCMSData                 = asn1.ObjectIdentifier{1, 2, 840, 113549, 1, 7, 1}
	oidAttrContentType         = asn1.ObjectIdentifier{1, 2, 840, 113549, 1, 9, 3}
	oidAttrMessageDigest       = asn1.ObjectIdentifier{1, 2, 840, 113549, 1, 9, 4}
	oidAttrSigningTime         = asn1.ObjectIdentifier{1, 2, 840, 113549, 1, 9, 5}
	oidSHA256                  = asn1.ObjectIdentifier{2, 16, 840, 1, 101, 3, 4, 2, 1}
	oidECDSAWithSHA256         = asn1.ObjectIdentifier{1, 2, 840, 10045, 4, 3, 2}
	oidECPublicKey             = asn1.ObjectIdentifier{1, 2, 840, 10045, 2, 1}
	oidRSAWithSHA256           = asn1.ObjectIdentifier{1, 2, 840, 113549, 1, 1, 11}
	oidRSAEncryption           = asn1.ObjectIdentifier{1, 2, 840, 113549, 1, 1, 1}
)

var (
	reStdBase64 = regexp.MustCompile(`^[A-Za-z0-9+/]+={0,2}$`)
	reHexBytes  = regexp.MustCompile(`^(?:[0-9a-fA-F]{2})+$`)
)

func appleB64(v, field string) ([]byte, error) {
	if v == "" || len(v)%4 != 0 || !reStdBase64.MatchString(v) {
		return nil, fmt.Errorf("%s must be Base64", field)
	}
	return base64.StdEncoding.DecodeString(v)
}

func appleHex(v, field string) ([]byte, error) {
	if !reHexBytes.MatchString(v) {
		return nil, fmt.Errorf("%s must be hexadecimal", field)
	}
	return hex.DecodeString(v)
}

// derChildren splits DER content into its elements.
func derChildren(b []byte) ([]asn1.RawValue, error) {
	var out []asn1.RawValue
	for len(b) > 0 {
		var rv asn1.RawValue
		rest, err := asn1.Unmarshal(b, &rv)
		if err != nil {
			return nil, err
		}
		out = append(out, rv)
		b = rest
	}
	return out, nil
}

func derOID(rv asn1.RawValue) (asn1.ObjectIdentifier, error) {
	var oid asn1.ObjectIdentifier
	rest, err := asn1.Unmarshal(rv.FullBytes, &oid)
	if err == nil && len(rest) != 0 {
		err = errors.New("trailing bytes")
	}
	return oid, err
}

func isUniversal(rv asn1.RawValue, tag int) bool {
	return rv.Class == asn1.ClassUniversal && rv.Tag == tag
}

func isContext(rv asn1.RawValue, tag int) bool {
	return rv.Class == asn1.ClassContextSpecific && rv.Tag == tag && rv.IsCompound
}

func hasExtension(c *x509.Certificate, oid asn1.ObjectIdentifier) bool {
	for _, e := range c.Extensions {
		if e.Id.Equal(oid) {
			return true
		}
	}
	return false
}

// issuedBy checks the issuer name and the issuer's signature on the certificate.
func issuedBy(child, parent *x509.Certificate) bool {
	return bytes.Equal(child.RawIssuer, parent.RawSubject) && child.CheckSignatureFrom(parent) == nil
}

var errAppleCMS = errors.New("malformed Apple Pay signature")

// verifyApplePaySignature checks a PKPaymentToken's detached CMS signature. It mirrors the BFF verifier
// (backend/src/payments/applepay/token.ts) so the Node and Go vaults accept and refuse the same tokens.
func verifyApplePaySignature(tok ApplePayPaymentToken, roots []*x509.Certificate, now time.Time, tolerance time.Duration) error {
	pd := tok.PaymentData
	h := pd.Header

	// 1. Field encodings and the signed content.
	var keyBytes []byte
	var err error
	switch pd.Version {
	case "EC_v1":
		keyBytes, err = appleB64(h.EphemeralPublicKey, "header.ephemeralPublicKey")
	case "RSA_v1":
		keyBytes, err = appleB64(h.WrappedKey, "header.wrappedKey")
	default:
		return fmt.Errorf("unsupported Apple Pay version %q", pd.Version)
	}
	if err != nil {
		return err
	}
	dataBytes, err := appleB64(pd.Data, "data")
	if err != nil {
		return err
	}
	if _, err := appleB64(h.PublicKeyHash, "header.publicKeyHash"); err != nil {
		return err
	}
	txBytes, err := appleHex(h.TransactionID, "header.transactionId")
	if err != nil {
		return err
	}
	var appData []byte
	if h.ApplicationData != "" {
		if appData, err = appleHex(h.ApplicationData, "header.applicationData"); err != nil {
			return err
		}
	}
	if tok.TransactionIdentifier == "" || !equalFoldASCII(tok.TransactionIdentifier, h.TransactionID) {
		return errors.New("transactionIdentifier does not match header.transactionId")
	}
	signed := make([]byte, 0, len(keyBytes)+len(dataBytes)+len(txBytes)+len(appData))
	signed = append(append(append(append(signed, keyBytes...), dataBytes...), txBytes...), appData...)

	// 2. CMS SignedData structure.
	sig, err := appleB64(pd.Signature, "signature")
	if err != nil {
		return err
	}
	var ci asn1.RawValue
	if rest, err := asn1.Unmarshal(sig, &ci); err != nil || len(rest) != 0 || !isUniversal(ci, asn1.TagSequence) {
		return errAppleCMS
	}
	ciParts, err := derChildren(ci.Bytes)
	if err != nil || len(ciParts) != 2 || !isContext(ciParts[1], 0) {
		return errAppleCMS
	}
	if oid, err := derOID(ciParts[0]); err != nil || !oid.Equal(oidCMSSignedData) {
		return errors.New("signature is not CMS SignedData")
	}
	sdOuter, err := derChildren(ciParts[1].Bytes)
	if err != nil || len(sdOuter) != 1 || !isUniversal(sdOuter[0], asn1.TagSequence) {
		return errAppleCMS
	}
	sd, err := derChildren(sdOuter[0].Bytes)
	if err != nil || len(sd) < 4 || !isUniversal(sd[2], asn1.TagSequence) {
		return errAppleCMS
	}
	encap, err := derChildren(sd[2].Bytes)
	if err != nil || len(encap) == 0 {
		return errAppleCMS
	}
	if oid, err := derOID(encap[0]); err != nil || !oid.Equal(oidCMSData) {
		return errors.New("unexpected encapsulated content type")
	}
	if len(encap) > 1 {
		return errors.New("signature must be detached")
	}
	idx := 3
	var certs []*x509.Certificate
	if isContext(sd[idx], 0) {
		raws, err := derChildren(sd[idx].Bytes)
		if err != nil {
			return errAppleCMS
		}
		for _, r := range raws {
			c, err := x509.ParseCertificate(r.FullBytes)
			if err != nil {
				return errors.New("unreadable certificate in signature")
			}
			certs = append(certs, c)
		}
		idx++
	}
	if idx < len(sd) && isContext(sd[idx], 1) {
		idx++ // CRLs, unused
	}
	if idx >= len(sd) || !isUniversal(sd[idx], asn1.TagSet) {
		return errAppleCMS
	}
	signerInfos, err := derChildren(sd[idx].Bytes)
	if err != nil || len(signerInfos) != 1 || !isUniversal(signerInfos[0], asn1.TagSequence) {
		return errors.New("exactly one signer is required")
	}
	si, err := derChildren(signerInfos[0].Bytes)
	if err != nil || len(si) < 6 {
		return errAppleCMS
	}

	// 3. Signer chain: leaf (marker) -> intermediate (marker) -> trusted root.
	var leaf, inter *x509.Certificate
	for _, c := range certs {
		if leaf == nil && hasExtension(c, oidAppleLeafMarker) {
			leaf = c
		}
		if inter == nil && hasExtension(c, oidAppleIntermediateMarker) {
			inter = c
		}
	}
	if leaf == nil {
		return errors.New("leaf certificate with the Apple Pay marker OID is missing")
	}
	if inter == nil {
		return errors.New("intermediate certificate with the Apple Pay marker OID is missing")
	}
	if !inter.IsCA || !inter.BasicConstraintsValid {
		return errors.New("intermediate certificate is not a CA")
	}
	if !issuedBy(leaf, inter) {
		return errors.New("leaf certificate is not issued by the Apple Pay intermediate")
	}
	chained := false
	for _, r := range roots {
		if r != nil && issuedBy(inter, r) {
			chained = true
			break
		}
	}
	if !chained {
		return errors.New("intermediate certificate does not chain to a trusted Apple Pay root")
	}

	// SignerInfo must name the leaf (issuerAndSerialNumber).
	if !isUniversal(si[1], asn1.TagSequence) {
		return errAppleCMS
	}
	sid, err := derChildren(si[1].Bytes)
	if err != nil || len(sid) != 2 {
		return errors.New("signer must be identified by issuer and serial number")
	}
	var serial *big.Int
	if _, err := asn1.Unmarshal(sid[1].FullBytes, &serial); err != nil {
		return errAppleCMS
	}
	if !bytes.Equal(sid[0].FullBytes, leaf.RawIssuer) || serial.Cmp(leaf.SerialNumber) != 0 {
		return errors.New("signer is not the Apple Pay leaf certificate")
	}

	// 4. Algorithms, signed attributes, message digest and signing time.
	digestAlg, err := derChildren(si[2].Bytes)
	if err != nil || len(digestAlg) == 0 {
		return errAppleCMS
	}
	if oid, err := derOID(digestAlg[0]); err != nil || !oid.Equal(oidSHA256) {
		return errors.New("digest algorithm must be SHA-256")
	}
	if !isContext(si[3], 0) {
		return errors.New("signed attributes are required")
	}
	attrs, err := derChildren(si[3].Bytes)
	if err != nil {
		return errAppleCMS
	}
	var contentTypeOK bool
	var digest []byte
	var signingTime time.Time
	var haveTime bool
	for _, a := range attrs {
		parts, err := derChildren(a.Bytes)
		if err != nil || len(parts) != 2 || !isUniversal(parts[1], asn1.TagSet) {
			return errAppleCMS
		}
		typ, err := derOID(parts[0])
		if err != nil {
			return errAppleCMS
		}
		vals, err := derChildren(parts[1].Bytes)
		if err != nil || len(vals) != 1 {
			return errors.New("signed attribute must have one value")
		}
		v := vals[0]
		switch {
		case typ.Equal(oidAttrContentType):
			oid, err := derOID(v)
			contentTypeOK = err == nil && oid.Equal(oidCMSData)
		case typ.Equal(oidAttrMessageDigest):
			if !isUniversal(v, asn1.TagOctetString) {
				return errAppleCMS
			}
			digest = v.Bytes
		case typ.Equal(oidAttrSigningTime):
			if _, err := asn1.Unmarshal(v.FullBytes, &signingTime); err != nil {
				return errors.New("unsupported CMS signing time encoding")
			}
			haveTime = true
		}
	}
	if !contentTypeOK {
		return errors.New("signed contentType attribute missing")
	}
	if digest == nil {
		return errors.New("signed messageDigest attribute missing")
	}
	sum := sha256.Sum256(signed)
	if !bytes.Equal(digest, sum[:]) {
		return errors.New("token content does not match the signed digest")
	}
	if !haveTime {
		return errors.New("signed signingTime attribute missing")
	}
	if d := now.Sub(signingTime); d > tolerance || d < -tolerance {
		return errors.New("signing time is outside the allowed window (possible replay)")
	}
	for _, c := range []*x509.Certificate{leaf, inter} {
		if signingTime.Before(c.NotBefore) || signingTime.After(c.NotAfter) {
			return errors.New("signer certificate was not valid at the signing time")
		}
	}

	sigAlgParts, err := derChildren(si[4].Bytes)
	if err != nil || len(sigAlgParts) == 0 {
		return errAppleCMS
	}
	sigAlg, err := derOID(sigAlgParts[0])
	if err != nil {
		return errAppleCMS
	}
	var alg x509.SignatureAlgorithm
	switch {
	case (sigAlg.Equal(oidECDSAWithSHA256) || sigAlg.Equal(oidECPublicKey)) && leaf.PublicKeyAlgorithm == x509.ECDSA:
		alg = x509.ECDSAWithSHA256
	case (sigAlg.Equal(oidRSAWithSHA256) || sigAlg.Equal(oidRSAEncryption)) && leaf.PublicKeyAlgorithm == x509.RSA:
		alg = x509.SHA256WithRSA
	default:
		return errors.New("unsupported signature algorithm")
	}
	if !isUniversal(si[5], asn1.TagOctetString) {
		return errAppleCMS
	}
	// Signed attributes are signed as a DER SET (tag 0x31), not with their [0] IMPLICIT tag.
	attrsDER := append([]byte(nil), si[3].FullBytes...)
	attrsDER[0] = 0x31
	if err := leaf.CheckSignature(alg, attrsDER, si[5].Bytes); err != nil {
		return errors.New("token signature is invalid")
	}
	return nil
}

func equalFoldASCII(a, b string) bool {
	return bytes.EqualFold([]byte(a), []byte(b))
}
