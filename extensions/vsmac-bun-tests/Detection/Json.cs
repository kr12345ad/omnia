using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace Omnia.BunNodeTests.Detection
{
	/// <summary>
	/// Small JSON reader used for package.json. We avoid Newtonsoft/System.Text.Json
	/// so the same source compiles for the legacy net472 addin host and the .NET 7
	/// host used by VS for Mac 17.6.
	/// </summary>
	internal static class Json
	{
		public static object Parse (string text)
		{
			if (text == null)
				throw new ArgumentNullException ("text");

			var parser = new Parser (text);
			var value = parser.ParseValue ();
			parser.SkipWhitespace ();
			if (!parser.AtEnd)
				throw new FormatException ("Unexpected trailing JSON content.");
			return value;
		}

		public static Dictionary<string, object> AsObject (object value)
		{
			return value as Dictionary<string, object>;
		}

		public static string GetString (Dictionary<string, object> obj, string key)
		{
			if (obj == null || key == null)
				return null;

			object value;
			if (!obj.TryGetValue (key, out value))
				return null;
			return value as string;
		}

		sealed class Parser
		{
			readonly string text;
			int pos;

			public Parser (string text)
			{
				this.text = text;
			}

			public bool AtEnd {
				get { return pos >= text.Length; }
			}

			public object ParseValue ()
			{
				SkipWhitespace ();
				if (AtEnd)
					throw new FormatException ("Unexpected end of JSON.");

				var c = text[pos];
				if (c == '{')
					return ParseObject ();
				if (c == '[')
					return ParseArray ();
				if (c == '"')
					return ParseString ();
				if (c == 't' || c == 'f')
					return ParseBoolean ();
				if (c == 'n')
					return ParseNull ();
				return ParseNumber ();
			}

			Dictionary<string, object> ParseObject ()
			{
				Expect ('{');
				var result = new Dictionary<string, object> (StringComparer.Ordinal);
				SkipWhitespace ();
				if (Peek ('}')) {
					pos++;
					return result;
				}

				while (true) {
					SkipWhitespace ();
					var key = ParseString ();
					SkipWhitespace ();
					Expect (':');
					var value = ParseValue ();
					result[key] = value;
					SkipWhitespace ();
					if (Peek (',')) {
						pos++;
						continue;
					}
					Expect ('}');
					return result;
				}
			}

			List<object> ParseArray ()
			{
				Expect ('[');
				var result = new List<object> ();
				SkipWhitespace ();
				if (Peek (']')) {
					pos++;
					return result;
				}

				while (true) {
					result.Add (ParseValue ());
					SkipWhitespace ();
					if (Peek (',')) {
						pos++;
						continue;
					}
					Expect (']');
					return result;
				}
			}

			string ParseString ()
			{
				Expect ('"');
				var sb = new StringBuilder ();
				while (!AtEnd) {
					var c = text[pos++];
					if (c == '"')
						return sb.ToString ();
					if (c != '\\') {
						sb.Append (c);
						continue;
					}

					if (AtEnd)
						break;
					var escape = text[pos++];
					switch (escape) {
					case '"': sb.Append ('"'); break;
					case '\\': sb.Append ('\\'); break;
					case '/': sb.Append ('/'); break;
					case 'b': sb.Append ('\b'); break;
					case 'f': sb.Append ('\f'); break;
					case 'n': sb.Append ('\n'); break;
					case 'r': sb.Append ('\r'); break;
					case 't': sb.Append ('\t'); break;
					case 'u':
						if (pos + 4 > text.Length)
							throw new FormatException ("Invalid unicode escape in JSON.");
						var hex = text.Substring (pos, 4);
						int code;
						if (!int.TryParse (hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code))
							throw new FormatException ("Invalid unicode escape in JSON.");
						sb.Append ((char)code);
						pos += 4;
						break;
					default:
						throw new FormatException ("Invalid escape in JSON string.");
					}
				}
				throw new FormatException ("Unterminated JSON string.");
			}

			object ParseNumber ()
			{
				var start = pos;
				while (!AtEnd) {
					var c = text[pos];
					if ((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E')
						pos++;
					else
						break;
				}
				if (start == pos)
					throw new FormatException ("Invalid JSON value.");

				double number;
				if (!double.TryParse (text.Substring (start, pos - start), NumberStyles.Float, CultureInfo.InvariantCulture, out number))
					throw new FormatException ("Invalid JSON number.");
				return number;
			}

			object ParseBoolean ()
			{
				if (pos + 4 <= text.Length && string.CompareOrdinal (text, pos, "true", 0, 4) == 0) {
					pos += 4;
					return true;
				}
				if (pos + 5 <= text.Length && string.CompareOrdinal (text, pos, "false", 0, 5) == 0) {
					pos += 5;
					return false;
				}
				throw new FormatException ("Invalid JSON literal.");
			}

			object ParseNull ()
			{
				if (pos + 4 <= text.Length && string.CompareOrdinal (text, pos, "null", 0, 4) == 0) {
					pos += 4;
					return null;
				}
				throw new FormatException ("Invalid JSON literal.");
			}

			public void SkipWhitespace ()
			{
				while (!AtEnd) {
					var c = text[pos];
					if (c == ' ' || c == '\t' || c == '\r' || c == '\n')
						pos++;
					else
						break;
				}
			}

			bool Peek (char c)
			{
				return !AtEnd && text[pos] == c;
			}

			void Expect (char c)
			{
				if (AtEnd || text[pos] != c)
					throw new FormatException ("Expected '" + c + "' in JSON.");
				pos++;
			}
		}
	}
}
