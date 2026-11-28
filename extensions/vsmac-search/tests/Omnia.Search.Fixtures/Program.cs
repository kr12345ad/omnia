using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using Omnia.Search;

namespace Omnia.Search.Fixtures
{
	static class Program
	{
		static int failures;
		static int checks;
		static string tempRoot;

		static int Main (string[] args)
		{
			tempRoot = Path.Combine (Path.GetTempPath (), "omnia-search-fixtures-" + Guid.NewGuid ().ToString ("N"));
			Directory.CreateDirectory (tempRoot);
			Console.WriteLine ("Fixture root: " + tempRoot);
			try {
				PythonFixture ();
				PythonMarkerFixtures ();
				RustFixture ();
				RustTokioFixture ();
				CppFixture ();
				JavaGradleFixture ();
				KotlinMavenFixture ();
				SwiftFixture ();
				CSharpFixture ();
				FSharpFixture ();
				GoFixture ();
				RubyFixture ();
				PhpFixture ();
				JavaScriptFixture ();
				JavaScriptFrameworkFixtures ();
				NestedProjectFixture ();
				PlainQueryFixture ();

				Console.WriteLine ();
				if (failures == 0) {
					Console.WriteLine ("PASS: " + checks + " assertions.");
					return 0;
				}
				Console.WriteLine ("FAIL: " + failures + " of " + checks + " assertions failed.");
				return 1;
			} finally {
				try {
					Directory.Delete (tempRoot, true);
				} catch {
					// Temporary fixture cleanup is best-effort.
				}
			}
		}

		static void PythonFixture ()
		{
			Console.WriteLine ("[python]");
			var ws = Workspace ("python");
			Write (ws, "pyproject.toml", "[tool.pytest.ini_options]\ntestpaths = [\"tests\"]\n");
			Write (ws, "tests/test_math.py", @"import unittest

def test_add():
    assert 1 + 1 == 2

class TestMath(unittest.TestCase):
    def test_subtract(self):
        self.assertEqual(2 - 1, 1)

    @unittest.skip(""not today"")
    def test_skipped(self):
        pass

class MathTests(unittest.TestCase):
    def test_multiply(self):
        self.assertEqual(2 * 2, 4)
");

			var index = Index (ws);
			var add = FindTest (index, "test_add", TestLanguage.Python);
			var cls = FindTest (index, "TestMath", TestLanguage.Python);
			var subtract = FindTest (index, "test_subtract", TestLanguage.Python);
			var unittestClass = FindTest (index, "MathTests", TestLanguage.Python);
			var multiply = FindTest (index, "test_multiply", TestLanguage.Python);
			Check (add != null, "python: test_add discovered");
			Check (cls != null, "python: TestMath class discovered");
			Check (subtract != null, "python: TestMath.test_subtract discovered");
			Check (unittestClass != null, "python: unittest.TestCase class discovered");
			Check (multiply != null, "python: unittest.TestCase method discovered");
			Check (FindTest (index, "test_skipped", TestLanguage.Python) == null, "python: skipped test omitted");
			if (add != null) {
				Check (add.Runner == TestRunnerKind.Pytest, "python: runner is pytest");
				CheckSubtitle (add, new[] { "python", "tests/test_math.py" }, "python test_add");
				CheckCommand (add, "python3", new[] { "-m", "pytest", "-q", "-k", "test_add" }, ws, "python test_add");
			}

			var file = FindFile (index, "tests/test_math.py", TestLanguage.Python);
			Check (file != null, "python: test file discovered");
			if (file != null) {
				CheckCommand (file, "python3", new[] { "-m", "pytest", "-q", "tests/test_math.py" }, ws, "python file");
				CheckSubtitle (file, new[] { "python", "test file", "tests/test_math.py" }, "python file");
			}

			RunReal (add, "python pytest");
		}

		static void PythonMarkerFixtures ()
		{
			Console.WriteLine ("[python markers]");
			var iniWorkspace = Workspace ("python_pytest_ini");
			Write (iniWorkspace, "pytest.ini", "[pytest]\n");
			Write (iniWorkspace, "test_ini.py", "def test_ini():\n    pass\n");
			var iniIndex = Index (iniWorkspace);
			var iniTest = FindTest (iniIndex, "test_ini", TestLanguage.Python);
			Check (iniTest != null, "python: pytest.ini project discovered");
			if (iniTest != null)
				CheckCommand (iniTest, "python3", new[] { "-m", "pytest", "-q", "-k", "test_ini" }, iniWorkspace, "python pytest.ini");

			var cfgWorkspace = Workspace ("python_setup_cfg");
			Write (cfgWorkspace, "setup.cfg", "[tool:pytest]\n");
			Write (cfgWorkspace, "test_cfg.py", "def test_cfg():\n    pass\n");
			var cfgIndex = Index (cfgWorkspace);
			var cfgTest = FindTest (cfgIndex, "test_cfg", TestLanguage.Python);
			Check (cfgTest != null, "python: setup.cfg project discovered");
			if (cfgTest != null)
				CheckCommand (cfgTest, "python3", new[] { "-m", "pytest", "-q", "-k", "test_cfg" }, cfgWorkspace, "python setup.cfg");
		}

		static void RustFixture ()
		{
			Console.WriteLine ("[rust]");
			var ws = Workspace ("rust");
			Write (ws, "Cargo.toml", @"[package]
name = ""fixture_rust""
version = ""0.1.0""
edition = ""2021""
");
			Write (ws, "src/lib.rs", @"pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_add() {
        assert_eq!(add(1, 2), 3);
    }

    #[test]
    #[ignore]
    fn test_ignored() {
        panic!(""ignored"");
    }
}
");

			var index = Index (ws);
			var add = FindTest (index, "test_add", TestLanguage.Rust);
			Check (add != null, "rust: test_add discovered");
			Check (FindTest (index, "test_ignored", TestLanguage.Rust) == null, "rust: ignored test omitted");
			if (add != null) {
				Check (add.Runner == TestRunnerKind.Cargo, "rust: runner is cargo");
				CheckSubtitle (add, new[] { "rust", "src/lib.rs" }, "rust test_add");
				CheckCommand (add, "cargo", new[] { "test", "test_add" }, ws, "rust test_add");
			}

			var file = FindFile (index, "src/lib.rs", TestLanguage.Rust);
			Check (file != null, "rust: inline test file discovered");
			if (file != null)
				CheckCommand (file, "cargo", new[] { "test" }, ws, "rust file");

			RunReal (add, "cargo test");
		}

		static void RustTokioFixture ()
		{
			Console.WriteLine ("[rust tokio]");
			var ws = Workspace ("rust_tokio");
			Write (ws, "Cargo.toml", @"[package]
name = ""fixture_rust_tokio""
version = ""0.1.0""
edition = ""2021""
");
			Write (ws, "src/lib.rs", @"pub struct Tokio;

#[tokio::test]
async fn test_async_add() {
}
");

			var index = Index (ws);
			var add = FindTest (index, "test_async_add", TestLanguage.Rust);
			Check (add != null, "rust tokio: #[tokio::test] discovered");
			if (add != null) {
				Check (add.Runner == TestRunnerKind.Cargo, "rust tokio: runner is cargo");
				CheckCommand (add, "cargo", new[] { "test", "test_async_add" }, ws, "rust tokio");
			}
		}

		static void CppFixture ()
		{
			Console.WriteLine ("[c/c++]");
			var ws = Workspace ("cpp");
			var build = Path.Combine (ws, "build");
			Write (ws, "CMakeLists.txt", @"cmake_minimum_required(VERSION 3.16)
project(fixture_cpp)
enable_testing()
add_test(NAME math.add COMMAND math_tests)
");
			Write (ws, "build/CTestTestfile.cmake", "# fixture\n");
			Write (ws, "tests/math_test.cpp", @"#include <gtest/gtest.h>

TEST(MathTest, Add) {
}

TEST_CASE(""catch add"") {
}

BOOST_AUTO_TEST_CASE(boost_add) {
}
");
			Write (ws, "tests/gtest_test.cpp", @"#include <gtest/gtest.h>

TEST(GTestSuite, Add) {
}
");
			Write (ws, "tests/catch_test.cpp", @"#include <catch2/catch_test_macros.hpp>

TEST_CASE(""catch2 add"") {
}
");
			Write (ws, "tests/doctest_test.cpp", @"#include <doctest/doctest.h>

TEST_CASE(""doctest add"") {
}
");

			var index = Index (ws);
			var gtest = FindTest (index, "MathTest.Add", TestLanguage.Cpp);
			var catchCase = FindTest (index, "catch add", TestLanguage.Cpp);
			var boost = FindTest (index, "boost_add", TestLanguage.Cpp);
			var ctest = FindTest (index, "math.add", TestLanguage.Cpp);
			var gtestOnly = FindTest (index, "GTestSuite.Add", TestLanguage.Cpp);
			var catch2 = FindTest (index, "catch2 add", TestLanguage.Cpp);
			var doctest = FindTest (index, "doctest add", TestLanguage.Cpp);
			Check (gtest != null, "c++: GoogleTest TEST discovered");
			Check (catchCase != null, "c++: Catch2/doctest TEST_CASE discovered");
			Check (boost != null, "c++: Boost.Test BOOST_AUTO_TEST_CASE discovered");
			Check (ctest != null, "c++: CTest add_test discovered");
			Check (gtestOnly != null && gtestOnly.Framework == TestFramework.GoogleTest, "c++: GoogleTest framework detected");
			Check (catch2 != null && catch2.Framework == TestFramework.Catch2, "c++: Catch2 framework detected");
			Check (doctest != null && doctest.Framework == TestFramework.Doctest, "c++: doctest framework detected");
			Check (boost != null && boost.Framework == TestFramework.BoostTest, "c++: Boost.Test framework detected");
			if (gtest != null) {
				Check (gtest.Runner == TestRunnerKind.CTest, "c++: runner is ctest");
				CheckSubtitle (gtest, new[] { "c/c++", "tests/math_test.cpp" }, "c++ gtest");
				CheckCommand (gtest, "ctest", new[] { "--output-on-failure", "-R", Regex.Escape ("MathTest.Add") }, build, "c++ gtest");
			}
			if (ctest != null)
				CheckCommand (ctest, "ctest", new[] { "--output-on-failure", "-R", Regex.Escape ("math.add") }, build, "c++ ctest");

			var cmakeFile = FindFile (index, "CMakeLists.txt", TestLanguage.Cpp);
			Check (cmakeFile != null, "c++: CMakeLists.txt test file discovered");
			if (cmakeFile != null)
				CheckCommand (cmakeFile, "ctest", new[] { "--output-on-failure" }, build, "c++ cmake file");

			var noBuildWorkspace = Workspace ("cpp_nobuild");
			Write (noBuildWorkspace, "CMakeLists.txt", "add_test(NAME nobuild COMMAND nobuild)\n");
			Write (noBuildWorkspace, "tests/nobuild_test.cpp", "TEST(NoBuild, Add) {\n}\n");
			var noBuildIndex = Index (noBuildWorkspace);
			var noBuildTest = FindTest (noBuildIndex, "NoBuild.Add", TestLanguage.Cpp);
			Check (noBuildTest != null, "c++: test discovered without build dir");
			if (noBuildTest != null) {
				var command = TestCommandBuilder.Build (noBuildTest);
				Check (command.Hint.IndexOf ("No CMake build directory", StringComparison.OrdinalIgnoreCase) >= 0,
					"c++: missing build dir hint");
				CheckEqual (noBuildWorkspace, command.WorkingDirectory, "c++: missing build dir working directory");
			}
		}

		static void JavaGradleFixture ()
		{
			Console.WriteLine ("[java gradle]");
			var ws = Workspace ("java_gradle");
			Write (ws, "build.gradle", "plugins { id 'java' }\n");
			Write (ws, "gradlew", "#!/bin/sh\nexit 0\n");
			Write (ws, "src/test/java/com/example/CalculatorTest.java", @"package com.example;

import org.junit.jupiter.api.Disabled;
import org.junit.jupiter.api.Test;

class CalculatorTest {
    @Test
    void addsNumbers() {
    }

    @Disabled
    @Test
    void skippedNumbers() {
    }
}
");

			var index = Index (ws);
			var add = FindTest (index, "addsNumbers", TestLanguage.Java);
			Check (add != null, "java: JUnit @Test method discovered");
			Check (FindTest (index, "skippedNumbers", TestLanguage.Java) == null, "java: @Disabled test omitted");
			if (add != null) {
				Check (add.Runner == TestRunnerKind.Gradle, "java: runner is gradle");
				CheckSubtitle (add, new[] { "java", "CalculatorTest.java" }, "java test");
				CheckCommand (add, Path.Combine (ws, "gradlew"), new[] { "test", "--tests", "addsNumbers" }, ws, "java test");
			}

			var file = FindFile (index, "src/test/java/com/example/CalculatorTest.java", TestLanguage.Java);
			Check (file != null, "java: test file discovered");
			if (file != null)
				CheckCommand (file, Path.Combine (ws, "gradlew"), new[] { "test", "--tests", "CalculatorTest" }, ws, "java file");
		}

		static void KotlinMavenFixture ()
		{
			Console.WriteLine ("[kotlin maven]");
			var ws = Workspace ("kotlin_maven");
			Write (ws, "pom.xml", @"<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>fixture</artifactId>
  <version>1.0</version>
</project>
");
			Write (ws, "src/test/kotlin/ExampleTest.kt", @"import org.junit.jupiter.api.Test

class ExampleTest {
    @Test
    fun addsNumbers() {
    }
}
");

			var index = Index (ws);
			var add = FindTest (index, "addsNumbers", TestLanguage.Kotlin);
			Check (add != null, "kotlin: JUnit @Test fun discovered");
			if (add != null) {
				Check (add.Runner == TestRunnerKind.Maven, "kotlin: runner is maven");
				CheckSubtitle (add, new[] { "kotlin", "ExampleTest.kt" }, "kotlin test");
				CheckCommand (add, "mvn", new[] { "-Dtest=addsNumbers", "test" }, ws, "kotlin test");
			}
		}

		static void SwiftFixture ()
		{
			Console.WriteLine ("[swift]");
			var ws = Workspace ("swift");
			Write (ws, "Package.swift", @"// swift-tools-version: 5.9
import PackageDescription

let package = Package(name: ""Fixture"")
");
			Write (ws, "Tests/FixtureTests/FixtureTests.swift", @"import XCTest
import Testing

final class FixtureTests: XCTestCase {
    func testAddition() {
    }

    @Test func swiftTestingAdd() {
    }
}
");

			var index = Index (ws);
			var xcTest = FindTest (index, "testAddition", TestLanguage.Swift);
			var swiftTesting = FindTest (index, "swiftTestingAdd", TestLanguage.Swift);
			Check (xcTest != null, "swift: XCTest func test... discovered");
			Check (swiftTesting != null, "swift: Swift Testing @Test discovered");
			if (xcTest != null) {
				Check (xcTest.Runner == TestRunnerKind.Swift, "swift: runner is swift test");
				CheckSubtitle (xcTest, new[] { "swift", "FixtureTests.swift" }, "swift xctest");
				CheckCommand (xcTest, "swift", new[] { "test", "--filter", "testAddition" }, ws, "swift xctest");
			}
			if (swiftTesting != null)
				CheckCommand (swiftTesting, "swift", new[] { "test", "--filter", "swiftTestingAdd" }, ws, "swift testing");
		}

		static void CSharpFixture ()
		{
			Console.WriteLine ("[c#]");
			var ws = Workspace ("csharp");
			var project = Path.Combine (ws, "Fixture.Tests");
			Write (ws, "Fixture.Tests/Fixture.Tests.csproj", @"<Project Sdk=""Microsoft.NET.Sdk"">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
  </PropertyGroup>
</Project>
");
			Write (ws, "Fixture.Tests/CalculatorTests.cs", @"using Xunit;
using NUnit.Framework;

public class CalculatorTests
{
    [Fact]
    public void AddsNumbers()
    {
    }

    [Theory]
    [InlineData(1)]
    public void TheoryAdds(int value)
    {
    }

    [Fact] public void InlineAdds() { }

    [Ignore]
    [Fact]
    public void IgnoredAdds()
    {
    }

    [Test]
    public void NUnitAdds()
    {
    }

    [TestMethod]
    public void MsTestAdds()
    {
    }
}
");

			var index = Index (ws);
			var fact = FindTest (index, "AddsNumbers", TestLanguage.CSharp);
			var theory = FindTest (index, "TheoryAdds", TestLanguage.CSharp);
			var inline = FindTest (index, "InlineAdds", TestLanguage.CSharp);
			var nunit = FindTest (index, "NUnitAdds", TestLanguage.CSharp);
			var mstest = FindTest (index, "MsTestAdds", TestLanguage.CSharp);
			Check (fact != null, "c#: xUnit [Fact] discovered");
			Check (theory != null, "c#: xUnit [Theory] discovered");
			Check (inline != null, "c#: same-line [Fact] method discovered");
			Check (FindTest (index, "IgnoredAdds", TestLanguage.CSharp) == null, "c#: [Ignore] test omitted");
			Check (nunit != null, "c#: NUnit [Test] discovered");
			Check (mstest != null, "c#: MSTest [TestMethod] discovered");
			if (fact != null) {
				Check (fact.Runner == TestRunnerKind.Dotnet, "c#: runner is dotnet test");
				CheckSubtitle (fact, new[] { "c#", "CalculatorTests.cs" }, "c# test");
				CheckCommand (fact, "dotnet", new[] { "test", "--filter", "AddsNumbers" }, project, "c# test");
			}

			var file = FindFile (index, "Fixture.Tests/CalculatorTests.cs", TestLanguage.CSharp);
			Check (file != null, "c#: test file discovered");
			if (file != null)
				CheckCommand (file, "dotnet", new[] { "test", "--filter", "CalculatorTests" }, project, "c# file");
		}

		static void FSharpFixture ()
		{
			Console.WriteLine ("[f#]");
			var ws = Workspace ("fsharp");
			var project = Path.Combine (ws, "Fixture.Tests");
			Write (ws, "Fixture.Tests/Fixture.Tests.fsproj", @"<Project Sdk=""Microsoft.NET.Sdk"">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
  </PropertyGroup>
</Project>
");
			Write (ws, "Fixture.Tests/Tests.fs", @"namespace Fixture.Tests

open NUnit.Framework

[<TestFixture>]
type CalculatorTests() =
    [<Test>]
    member _.AddsNumbers() =
        ()

[<Fact>]
let addsAgain () = ()

[<Test>] let inlineAdds () = ()

[<Ignore>]
[<Test>]
let ignoredAdds () = ()
");

			var index = Index (ws);
			var nunit = FindTest (index, "AddsNumbers", TestLanguage.FSharp);
			var fact = FindTest (index, "addsAgain", TestLanguage.FSharp);
			var inline = FindTest (index, "inlineAdds", TestLanguage.FSharp);
			Check (nunit != null, "f#: [<Test>] member discovered");
			Check (fact != null, "f#: [<Fact>] let discovered");
			Check (inline != null, "f#: same-line [<Test>] let discovered");
			Check (FindTest (index, "ignoredAdds", TestLanguage.FSharp) == null, "f#: [<Ignore>] test omitted");
			if (nunit != null) {
				Check (nunit.Runner == TestRunnerKind.Dotnet, "f#: runner is dotnet test");
				CheckCommand (nunit, "dotnet", new[] { "test", "--filter", "AddsNumbers" }, project, "f# test");
			}
		}

		static void GoFixture ()
		{
			Console.WriteLine ("[go]");
			var ws = Workspace ("go");
			Write (ws, "go.mod", "module example.com/fixture\n\ngo 1.21\n");
			Write (ws, "calc_test.go", @"package fixture

import ""testing""

func TestAdd(t *testing.T) {
}

func TestMain(m *testing.M) {
}
");

			var index = Index (ws);
			var add = FindTest (index, "TestAdd", TestLanguage.Go);
			Check (add != null, "go: func Test... discovered");
			Check (FindTest (index, "TestMain", TestLanguage.Go) == null, "go: TestMain omitted");
			if (add != null) {
				Check (add.Runner == TestRunnerKind.Go, "go: runner is go test");
				CheckSubtitle (add, new[] { "go", "calc_test.go" }, "go test");
				CheckCommand (add, "go", new[] { "test", "-run", "^TestAdd$", "./..." }, ws, "go test");
			}
		}

		static void RubyFixture ()
		{
			Console.WriteLine ("[ruby]");
			var ws = Workspace ("ruby");
			Write (ws, "Gemfile", "source \"https://rubygems.org\"\ngem \"rspec\"\n");
			Write (ws, ".rspec", "--require spec_helper\n");
			Write (ws, "spec/calc_spec.rb", @"describe ""Calculator"" do
  it ""adds numbers"" do
  end
end
");
			Write (ws, "test/calc_test.rb", @"require ""minitest/autorun""

class CalcTest < Minitest::Test
  def test_add
  end
end
");

			var index = Index (ws);
			var describe = FindTest (index, "Calculator", TestLanguage.Ruby);
			var rspec = FindTest (index, "adds numbers", TestLanguage.Ruby);
			var minitest = FindTest (index, "test_add", TestLanguage.Ruby);
			Check (describe != null, "ruby: RSpec describe discovered");
			Check (rspec != null, "ruby: RSpec it discovered");
			Check (minitest != null, "ruby: Minitest def test_ discovered");
			if (rspec != null) {
				Check (rspec.Runner == TestRunnerKind.RSpec, "ruby: RSpec runner");
				CheckSubtitle (rspec, new[] { "ruby", "spec/calc_spec.rb" }, "ruby rspec");
				CheckCommand (rspec, "bundle", new[] { "exec", "rspec", "-e", "adds numbers" }, ws, "ruby rspec");
			}
			if (minitest != null) {
				Check (minitest.Runner == TestRunnerKind.Minitest, "ruby: Minitest runner");
				CheckCommand (minitest, "ruby", new[] { "-Itest", "test/calc_test.rb", "-n", "test_add" }, ws, "ruby minitest");
			}
		}

		static void PhpFixture ()
		{
			Console.WriteLine ("[php]");
			var ws = Workspace ("php");
			Write (ws, "composer.json", "{ \"name\": \"fixture/php\" }\n");
			Write (ws, "vendor/bin/phpunit", "#!/bin/sh\nexit 0\n");
			Write (ws, "tests/CalculatorTest.php", @"<?php

use PHPUnit\Framework\TestCase;

class CalculatorTest extends TestCase
{
    public function testAdd()
    {
    }

    #[Test]
    public function addsNumbers()
    {
    }

    #[Test] public function inlineAdds()
    {
    }
}
");

			var index = Index (ws);
			var add = FindTest (index, "testAdd", TestLanguage.Php);
			var attribute = FindTest (index, "addsNumbers", TestLanguage.Php);
			var inline = FindTest (index, "inlineAdds", TestLanguage.Php);
			Check (add != null, "php: PHPUnit function test... discovered");
			Check (attribute != null, "php: PHPUnit #[Test] attribute discovered");
			Check (inline != null, "php: same-line #[Test] function discovered");
			if (add != null) {
				Check (add.Runner == TestRunnerKind.PhpUnit, "php: runner is phpunit");
				CheckSubtitle (add, new[] { "php", "CalculatorTest.php" }, "php test");
				CheckCommand (add, Path.Combine (ws, "vendor", "bin", "phpunit"), new[] { "--filter", "testAdd" }, ws, "php test");
			}
			if (attribute != null)
				CheckCommand (attribute, Path.Combine (ws, "vendor", "bin", "phpunit"), new[] { "--filter", "addsNumbers" }, ws, "php attribute");
		}

		static void JavaScriptFixture ()
		{
			Console.WriteLine ("[javascript]");
			var ws = Workspace ("js_bun");
			Write (ws, "package.json", @"{
  ""name"": ""js-bun-fixture"",
  ""packageManager"": ""bun@1.3.14"",
  ""scripts"": { ""test"": ""bun test"" }
}
");
			Write (ws, "math.test.ts", @"import { test, expect } from ""bun:test"";

test(""adds"", () => {
  expect(1 + 1).toBe(2);
});

test(""adds; touch pwned"", () => {
});
");

			var index = Index (ws);
			var add = FindTest (index, "adds", TestLanguage.JavaScript);
			var injection = FindTest (index, "adds; touch pwned", TestLanguage.JavaScript);
			Check (add != null, "javascript: bun:test literal discovered");
			Check (injection != null, "javascript: shell-looking name discovered");
			if (injection != null) {
				var command = TestCommandBuilder.Build (injection);
				Check (command.Arguments.Count == 4, "javascript: shell-looking name stays one argument");
				CheckEqual (Regex.Escape ("adds; touch pwned"), command.Arguments[2], "javascript: shell-looking name is escaped");
				Check (!File.Exists (Path.Combine (ws, "pwned")), "javascript: no shell side effect");
			}
			if (add != null) {
				Check (add.Runner == TestRunnerKind.Bun, "javascript: runner is bun");
				CheckSubtitle (add, new[] { "javascript", "math.test.ts" }, "javascript test");
				CheckCommand (add, "bun", new[] { "test", "-t", "adds", Path.Combine (ws, "math.test.ts") }, ws, "javascript test");
			}
			var file = FindFile (index, "math.test.ts", TestLanguage.JavaScript);
			Check (file != null, "javascript: test file discovered");
			if (file != null)
				CheckCommand (file, "bun", new[] { "test", Path.Combine (ws, "math.test.ts") }, ws, "javascript file");

			RunReal (add, "bun test");
		}

		static void JavaScriptFrameworkFixtures ()
		{
			Console.WriteLine ("[javascript frameworks]");

			var vitestWorkspace = Workspace ("js_vitest");
			Write (vitestWorkspace, "package.json", @"{ ""name"": ""js-vitest"", ""devDependencies"": { ""vitest"": ""^1.0.0"" } }");
			Write (vitestWorkspace, "calc.spec.ts", @"import { test } from ""vitest"";

test(""adds"", () => {});
");
			var vitestIndex = Index (vitestWorkspace);
			var vitest = FindTest (vitestIndex, "adds", TestLanguage.JavaScript);
			Check (vitest != null, "vitest: literal discovered");
			if (vitest != null) {
				Check (vitest.Runner == TestRunnerKind.Vitest, "vitest: runner detected");
				CheckCommand (vitest, "vitest", new[] { "run", "-t", "adds", Path.Combine (vitestWorkspace, "calc.spec.ts") }, vitestWorkspace, "vitest");
			}

			var jestWorkspace = Workspace ("js_jest");
			Write (jestWorkspace, "package.json", @"{ ""name"": ""js-jest"", ""devDependencies"": { ""jest"": ""^29.0.0"" } }");
			Write (jestWorkspace, "calc.test.js", @"test(""adds"", () => {});
");
			var jestIndex = Index (jestWorkspace);
			var jest = FindTest (jestIndex, "adds", TestLanguage.JavaScript);
			Check (jest != null, "jest: literal discovered");
			if (jest != null) {
				Check (jest.Runner == TestRunnerKind.Jest, "jest: runner detected");
				CheckCommand (jest, "jest", new[] { "-t", "adds", Path.Combine (jestWorkspace, "calc.test.js") }, jestWorkspace, "jest");
			}

			var mochaWorkspace = Workspace ("js_mocha");
			Write (mochaWorkspace, "package.json", @"{ ""name"": ""js-mocha"", ""devDependencies"": { ""mocha"": ""^10.0.0"" } }");
			Write (mochaWorkspace, "calc.spec.js", @"it(""adds"", () => {});
");
			var mochaIndex = Index (mochaWorkspace);
			var mocha = FindTest (mochaIndex, "adds", TestLanguage.JavaScript);
			Check (mocha != null, "mocha: literal discovered");
			if (mocha != null) {
				Check (mocha.Runner == TestRunnerKind.Mocha, "mocha: runner detected");
				CheckCommand (mocha, "mocha", new[] { "--grep", "adds", Path.Combine (mochaWorkspace, "calc.spec.js") }, mochaWorkspace, "mocha");
			}
		}

		static void NestedProjectFixture ()
		{
			Console.WriteLine ("[nested project]");
			var ws = Workspace ("nested");
			Write (ws, "pyproject.toml", "[tool.pytest.ini_options]\n");
			Write (ws, "service/pyproject.toml", "[tool.pytest.ini_options]\n");
			Write (ws, "service/tests/test_service.py", "def test_service():\n    pass\n");

			var index = Index (ws);
			var test = FindTest (index, "test_service", TestLanguage.Python);
			Check (test != null, "nested: test discovered");
			if (test != null) {
				var service = Path.Combine (ws, "service");
				CheckCommand (test, "python3", new[] { "-m", "pytest", "-q", "-k", "test_service" }, service, "nested test");
				CheckSubtitle (test, new[] { "service/tests/test_service.py", "service" }, "nested test");
			}
		}

		static void PlainQueryFixture ()
		{
			Console.WriteLine ("[plain query]");
			var ws = Workspace ("multi");
			Write (ws, "py/pyproject.toml", "[tool.pytest.ini_options]\n");
			Write (ws, "py/tests/test_math.py", "def test_add():\n    pass\n");
			Write (ws, "rust/Cargo.toml", "[package]\nname = \"fixture_multi\"\nversion = \"0.1.0\"\nedition = \"2021\"\n");
			Write (ws, "rust/src/lib.rs", "#[test]\nfn test_add() {\n}\n");

			var index = Index (ws);
			var matches = SearchIndex.Match (index, IntentParser.Parse ("add"), 50);
			Check (matches.Any (entry => entry.Kind == EntryKind.Test && entry.Language == TestLanguage.Python),
				"plain query: python test found");
			Check (matches.Any (entry => entry.Kind == EntryKind.Test && entry.Language == TestLanguage.Rust),
				"plain query: rust test found");
		}

		static string Workspace (string name)
		{
			var path = Path.Combine (tempRoot, name);
			Directory.CreateDirectory (path);
			return path;
		}

		static void Write (string workspace, string relative, string content)
		{
			var path = Path.Combine (workspace, relative.Replace ('/', Path.DirectorySeparatorChar));
			var directory = Path.GetDirectoryName (path);
			if (!string.IsNullOrEmpty (directory))
				Directory.CreateDirectory (directory);
			File.WriteAllText (path, content);
		}

		static SearchIndex Index (string workspace)
		{
			return SearchIndex.Build (new[] { workspace }, CancellationToken.None);
		}

		static SearchEntry FindTest (SearchIndex index, string title, TestLanguage language)
		{
			foreach (var entry in index.Entries) {
				if (entry.Kind == EntryKind.Test &&
				    string.Equals (entry.Title, title, StringComparison.Ordinal) &&
				    entry.Language == language)
					return entry;
			}
			return null;
		}

		static SearchEntry FindFile (SearchIndex index, string relative, TestLanguage language)
		{
			foreach (var entry in index.Entries) {
				if (entry.Kind == EntryKind.TestFile &&
				    string.Equals (entry.Title, relative, StringComparison.Ordinal) &&
				    entry.Language == language)
					return entry;
			}
			return null;
		}

		static void Check (bool condition, string message)
		{
			checks++;
			if (condition)
				return;
			failures++;
			Console.WriteLine ("  FAIL " + message);
		}

		static void CheckEqual (string expected, string actual, string message)
		{
			checks++;
			if (string.Equals (expected, actual, StringComparison.Ordinal))
				return;
			failures++;
			Console.WriteLine ("  FAIL " + message + ": expected <" + expected + "> actual <" + actual + ">");
		}

		static void CheckSubtitle (SearchEntry entry, string[] fragments, string message)
		{
			if (entry == null) {
				Check (false, message + " subtitle: entry missing");
				return;
			}
			foreach (var fragment in fragments) {
				Check (entry.Subtitle.IndexOf (fragment, StringComparison.OrdinalIgnoreCase) >= 0,
					message + " subtitle contains '" + fragment + "' (actual: " + entry.Subtitle + ")");
			}
		}

		static void CheckCommand (
			SearchEntry entry,
			string expectedExecutable,
			string[] expectedArguments,
			string expectedWorkingDirectory,
			string message)
		{
			if (entry == null) {
				Check (false, message + ": entry missing");
				return;
			}
			var command = TestCommandBuilder.Build (entry);
			CheckEqual (expectedExecutable, command.Executable, message + " executable");
			Check (command.Arguments.SequenceEqual (expectedArguments),
				message + " arguments expected [" + string.Join (", ", expectedArguments) +
				"] actual [" + string.Join (", ", command.Arguments) + "]");
			CheckEqual (expectedWorkingDirectory, command.WorkingDirectory, message + " working directory");
		}

		static void RunReal (SearchEntry entry, string label)
		{
			if (entry == null) {
				Check (false, label + ": entry missing");
				return;
			}
			var command = TestCommandBuilder.Build (entry);
			var executable = ResolveRealExecutable (command);
			if (string.IsNullOrEmpty (executable)) {
				Console.WriteLine ("  SKIP " + label + " (tool not installed)");
				return;
			}

			Console.WriteLine ("  RUN  " + label + ": " + PathUtil.FileName (executable) + " " +
				string.Join (" ", command.Arguments.Select (PathUtil.QuoteForDisplay)));
			var result = CommandRunner.Run (executable, command.Arguments, command.WorkingDirectory, 120000);
			Check (result.Succeeded, label + " failed: " +
				(result.Started ? "exit " + result.ExitCode : result.Error) + "\n" + result.Output);
		}

		static string ResolveRealExecutable (TestCommand command)
		{
			if (command == null)
				return null;
			switch (command.Runner) {
			case TestRunnerKind.Pytest: return ToolResolver.Python3;
			case TestRunnerKind.Cargo: return ToolResolver.Cargo;
			case TestRunnerKind.Bun: return ToolResolver.Bun;
			case TestRunnerKind.Node: return ToolResolver.Node;
			case TestRunnerKind.CTest: return ToolResolver.Ctest;
			case TestRunnerKind.Gradle: return ToolResolver.Gradle;
			case TestRunnerKind.Maven: return ToolResolver.Maven;
			case TestRunnerKind.Swift: return ToolResolver.Swift;
			case TestRunnerKind.Dotnet: return ToolResolver.Dotnet;
			case TestRunnerKind.Go: return ToolResolver.Go;
			case TestRunnerKind.RSpec: return ToolResolver.Bundle;
			case TestRunnerKind.Minitest: return ToolResolver.Ruby;
			case TestRunnerKind.PhpUnit: return ToolResolver.PhpUnit;
			}
			if (Path.IsPathRooted (command.Executable))
				return File.Exists (command.Executable) ? command.Executable : null;
			return ToolResolver.Resolve (command.Executable);
		}
	}
}
